import { randomUUID } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from '../e2e/database';
import {
	MASTER_PASSWORD,
	allMembersKey,
	begin,
	boardShot,
	newItem,
	pace,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	shot,
	test,
	unlock,
	watchCsp,
	expectShareable,
	openPage,
} from '../e2e/helpers';

// The WireCloud mode end to end: sign-in through the fake WireCloud
// (playwright.wirecloud.config.ts), the company as a managed org, events
// from WireCloud, the plan's vault limit and a refused sign-in.
const FAKE = 'http://127.0.0.1:8090';
const COMPANY = 'acme';
const ORG = 'Acme-Cloud-Org';
const VAULT_1 = 'Cloud-Vault-One';
const VAULT_2 = 'Cloud-Vault-Two';
const ITEM = 'Cloud-Item-Marker';

test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

let aContext: BrowserContext;
let a: Page;
let bContext: BrowserContext;
let b: Page;
let orgId = '';
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	aContext = await browser.newContext();
	a = await aContext.newPage();
	bContext = await browser.newContext();
	b = await bContext.newPage();
	await watchCsp(a, csp);
	await watchCsp(b, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	await aContext.close();
	await bContext.close();
});

async function fake(path: string, body: unknown) {
	const response = await fetch(`${FAKE}${path}`, {
		method: 'POST',
		body: JSON.stringify(body),
	});
	expect(response.status).toBe(200);
	return response.json() as Promise<{ token?: string }>;
}

// The account the fake signs in next; every sign-in carries the plan, as
// WireCloud's contract does (one without it would remove the limit).
function account(sub: string, role: string | null) {
	return fake('/test/next', {
		sub,
		email: `${sub}@example.test`,
		name: sub,
		wc: {
			ver: 1,
			memberships: role
				? [
						{
							company: COMPANY,
							name: ORG,
							tool_role: role,
							teams: [],
							plan: { key: 'team', limits: { vaults: 1 } },
						},
					]
				: [],
			private_access: role !== null,
		},
	});
}

async function signIn(page: Page) {
	await pace();
	await page.goto('/login');
	await expect(page.getByLabel('Email')).toHaveCount(0);
	await page.getByRole('button', { name: 'Sign in with WireCloud' }).click();
}

let sequence = 0;
// One event from WireCloud, with an admin token from the fake.
async function deliver(type: string, fields: Record<string, string>) {
	const { token } = await fake('/test/admin-token', {
		scopes: ['events:write'],
	});
	const response = await fetch('http://localhost:8080/wc/v1/events', {
		method: 'POST',
		headers: {
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
		},
		body: JSON.stringify({
			events: [
				{
					id: randomUUID(),
					type,
					sequence: ++sequence,
					at: new Date().toISOString(),
					company: COMPANY,
					...fields,
				},
			],
		}),
	});
	expect(response.status).toBe(200);
	expect(await response.json()).toMatchObject({ applied: 1 });
}

const group = (page: Page) => page.getByTestId(`group-${orgId}`);
const vaultButton = (page: Page, name: string) =>
	group(page).getByRole('button', { name });

test('signing in through WireCloud creates the account; then the master password is set', async () => {
	await account('alice', 'owner');
	await signIn(a);
	await setMasterPassword(a, MASTER_PASSWORD);
	await readCodesAndContinue(a);
	await shot(a, 'wirecloud-home');
});

test("the token's company is an org, and the admin client creates the org keys", async () => {
	await openPage(a, 'Organisations');
	await a.getByRole('link', { name: ORG }).click();
	await expect(a.getByRole('heading', { name: ORG, level: 1 })).toBeVisible();
	orgId = a.url().split('/').pop()!;
	await expect(a.getByTestId('org-managed')).toBeVisible();
	await boardShot(a, 'Org-WireCloud');
	await a.getByRole('tab', { name: 'Policies' }).click();
	await expect(
		a.locator('[data-testid=fingerprint]:visible').first()
	).toHaveText(/^[0-9a-f ]{39}$/);
	await shot(a, 'wirecloud-org');
});

test('the plan allows one vault: the second is refused with a message', async () => {
	await begin(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT_1);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a, VAULT_1).click();
	await expectShareable(a, true);
	await newItem(a, 'login', ITEM);
	await save(a);
	await expect(row(a, ITEM)).toBeVisible();
	// Before the booking end the item can be changed and trashed.
	await expect(a.getByTestId('edit')).toBeVisible();
	await a.getByTestId('item-more').click();
	await expect(
		a.getByRole('menuitem', { name: 'Move to trash' })
	).toBeVisible();
	await a.keyboard.press('Escape');

	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT_2);
	await a.getByTestId('vault-submit').click();
	await expect(a.getByTestId('vault-error')).toHaveText(
		'This plan’s limit for vaults is reached: 1.'
	);
	await shot(a, 'wirecloud-limit');
	await boardShot(a, 'Tarif-Limit');
	await a.keyboard.press('Escape');
	await expect(vaultButton(a, VAULT_2)).toHaveCount(0);
});

test('a member signs in and gets the key of "All members" while the admin client is open', async () => {
	await account('bob', 'member');
	await signIn(b);
	await setMasterPassword(b, MASTER_PASSWORD);
	await readCodesAndContinue(b);
	await allMembersKey(b, ORG, a);
});

test('membership.revoked: after a reload the org is gone for the member', async () => {
	await expect(group(b)).toBeVisible();
	// Two minutes back: no booking end (60 s) may claim it later.
	await deliver('membership.revoked', {
		account: 'bob',
		at: new Date(Date.now() - 120_000).toISOString(),
	});
	await b.reload();
	await unlock(b, MASTER_PASSWORD);
	// Enabled only once the sync (which also brings the orgs) has the vaults.
	await expect(b.getByTestId('new-item')).toBeEnabled();
	await expect(group(b)).toHaveCount(0);
	// The orgs page starts from that sync's orgs and loads them once more.
	await openPage(b, 'Organisations');
	await expect(b.getByTestId('orgs-managed')).toBeVisible();
	await expect(b.getByTestId(`org-${orgId}`)).toHaveCount(0);
});

test('booking end: the banner shows, nothing can be saved, reading and export work', async () => {
	// As WireCloud ends a booking: first everyone loses access, then the
	// company is suspended. Alice stays, read-only.
	await deliver('membership.revoked', { account: 'alice' });
	await deliver('org.suspended', {});
	await begin(a);
	await expect(a.getByTestId(`suspended-${orgId}`)).toBeVisible();
	await shot(a, 'wirecloud-suspended');
	// Bob's revocation came earlier than the booking end: he stays out.
	await begin(b);
	await expect(b.getByTestId('new-item')).toBeEnabled();
	await expect(group(b)).toHaveCount(0);

	await vaultButton(a, VAULT_1).click();
	// "New item" stays for the private vault; this one offers no change.
	await expectShareable(a, false);
	await row(a, ITEM).click();
	await expect(a.getByTestId('item-detail')).toBeVisible();
	await expect(a.getByTestId('edit')).toHaveCount(0);
	// Read-only: the older versions, but no trash.
	await a.getByTestId('item-more').click();
	await expect(a.getByRole('menuitem', { name: 'History' })).toBeVisible();
	await expect(
		a.getByRole('menuitem', { name: 'Move to trash' })
	).toHaveCount(0);
	await a.keyboard.press('Escape');
	await expect(a.getByRole('menu')).toHaveCount(0);
	await boardShot(a, 'Org-gesperrt');

	await openPage(a, 'Export and import');
	await a.getByTestId('export-csv').click();
	await a.getByText('I understand that the file is not encrypted').click();
	const [file] = await Promise.all([
		a.waitForEvent('download'),
		a.getByTestId('csv-confirm').click(),
	]);
	const chunks: Buffer[] = [];
	for await (const chunk of await file.createReadStream())
		chunks.push(chunk as Buffer);
	expect(Buffer.concat(chunks).toString('utf8')).toContain(ITEM);
});

test('signing out ends the WireCloud session; signed in again, the woken member reads with her team back', async () => {
	await begin(a);
	await expect(a.getByTestId(`suspended-${orgId}`)).toContainText(
		'read-only until'
	);
	await a.getByTestId('account-menu').click();
	await a.getByRole('menuitem', { name: 'Sign out' }).click();
	// A short ID token: the GET address (a long one is posted).
	await expect(a).toHaveURL(
		new RegExp(`^${FAKE}/api/auth/oauth2/end-session\\?id_token_hint=`)
	);
	await expect(a.getByText('Signed out of WireCloud.')).toBeVisible();

	// The booking has ended: WireCloud refuses with no_grant, WireVault lets
	// her in to read.
	await fake('/test/next', {
		sub: 'alice',
		email: 'alice@example.test',
		name: 'alice',
		wc: { ver: 1, error: 'no_grant' },
	});
	await signIn(a);
	await unlock(a, MASTER_PASSWORD);
	await expect(a.getByTestId(`suspended-${orgId}`)).toBeVisible();
	await expect(vaultButton(a, VAULT_1)).toBeVisible();
	await allMembersKey(a, ORG);
});

test('a refused sign-in shows wc_error=no_grant on the login page', async ({
	page,
}) => {
	await account('carol', null);
	await signIn(page);
	await expect(page).toHaveURL(/\/login\?wc_error=no_grant$/);
	await expect(
		page.getByText('Your WireCloud account is not enabled for it.')
	).toBeVisible();
	await shot(page, 'wirecloud-no-grant');
});
