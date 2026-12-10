import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	GUEST,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	authTimes,
	list,
	newItem,
	pace,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	shot,
	submitCredentials,
	test,
	unlock,
	watchCsp,
} from './helpers';

// Two accounts, one organisation: invitation, org vault, grant, promotion
// with the org key hand-over, removal. Both run through the real server.
const ORG = 'Acme-Org-Marker';
const VAULT_1 = 'Team-Vault-One';
const VAULT_2 = 'Team-Vault-Two';
const ITEM = 'Org-Item-Marker';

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
	authTimes.push(Date.now(), Date.now());
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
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

const group = (page: Page) => page.getByTestId(`group-${orgId}`);
const vaultButton = (page: Page, name: string) =>
	group(page).getByRole('button', { name });
const memberRow = (page: Page) => page.getByTestId(`member-${GUEST}`);
const fingerprint = (page: Page) =>
	page.locator('[data-testid=fingerprint]:visible').first();

// Reload locks the vault; unlocking syncs, which also fulfils key requests.
async function reopenHome(page: Page) {
	await page.goto('/');
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
async function openOrg(page: Page) {
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByRole('link', { name: ORG }).click();
	await expect(page.getByRole('heading', { name: ORG })).toBeVisible();
}
async function backToVault(page: Page) {
	// Org page, then the org list, then the vault.
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
}

test('A creates an organisation and invites B without SMTP; B registers through the link, compares the fingerprint and joins', async () => {
	await a.goto('/');
	await expect(a).toHaveURL(/\/setup$/);
	await submitCredentials(a, ADMIN, 'Create account');
	await setMasterPassword(a, MASTER_PASSWORD);
	await readCodesAndContinue(a);

	await a.getByRole('link', { name: 'Organisations' }).click();
	await a.getByTestId('org-name').fill(ORG);
	await a.getByTestId('org-create').click();
	await expect(a).toHaveURL(/\/orgs\/[^/]+$/);
	orgId = a.url().split('/').pop()!;
	await expect(a.getByRole('heading', { name: ORG })).toBeVisible();
	await shot(a, 'org');

	// The org key fingerprint, to compare with what B sees on the join page.
	await a.getByRole('tab', { name: 'Settings' }).click();
	await expect(fingerprint(a)).toHaveText(/^[0-9a-f ]{39}$/);
	const orgFingerprint = (await fingerprint(a).innerText()).trim();

	await a.getByRole('tab', { name: 'Invitations' }).click();
	await a.getByTestId('invite-email').fill(GUEST);
	await a.getByTestId('invite-role').selectOption('member');
	await a.getByTestId('invite-submit').click();
	// No SMTP on the e2e server: the link is shown instead of mailed.
	const inviteLink = (
		await a
			.getByText(/\/invite\/org\//)
			.first()
			.innerText()
	).trim();
	expect(inviteLink).toMatch(/\/invite\/org\/[^/]+$/);

	await b.goto(inviteLink);
	await expect(b.getByTestId('invite-summary')).toContainText(ORG);
	await expect(fingerprint(b)).toHaveText(orgFingerprint);
	await shot(b, 'org-join');
	// The invited address is locked: only the password is typed.
	await expect(b.getByLabel('Email')).toBeDisabled();
	await expect(b.getByLabel('Email')).toHaveValue(GUEST);
	await pace();
	await b.getByLabel('Login password', { exact: true }).fill(LOGIN_PASSWORD);
	await b
		.getByRole('button', { name: 'Create account', exact: true })
		.click();

	// The invitation page is the way back (`?to=`), so not the helper.
	await expect(b).toHaveURL(/\/master-password\?to=/);
	await b
		.getByLabel('Master password', { exact: true })
		.fill(MASTER_PASSWORD);
	await b.getByLabel('Repeat master password').fill(MASTER_PASSWORD);
	await b.getByRole('button', { name: 'Set master password' }).click();
	await expect(b).toHaveURL(/\/recovery-codes/);
	await b.getByText('I have stored the codes safely').click();
	await b.getByRole('button', { name: 'Continue' }).click();
	await expect(b).toHaveURL(/\/invite\/org\//);
	await b.getByTestId('invite-join').click();
	await expect(b).toHaveURL(`http://localhost:8080/orgs/${orgId}`);
	await expect(b.getByRole('heading', { name: ORG })).toBeVisible();
	// A plain member needs no org key: nothing to wait for.
	await expect(b.getByTestId('org-wait')).toHaveCount(0);
});

test('A creates an org vault with an item and gives B read; B sees the item and cannot change it', async () => {
	// A sees B with a membership key (the sync after B joined created it).
	await a.reload();
	await unlock(a, MASTER_PASSWORD);
	await openOrg(a);
	await expect(memberRow(a).getByTestId('member-status')).toHaveText('ready');

	await backToVault(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT_1);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a, VAULT_1).click();
	await newItem(a, 'login', ITEM);
	await save(a);
	await expect(row(a, ITEM)).toBeVisible();

	await a.getByTestId('vault-share').click();
	await a
		.getByRole('dialog')
		.locator('li', { hasText: GUEST })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(
		a
			.getByRole('dialog')
			.locator('li', { hasText: GUEST })
			.getByTestId('grant-role')
	).toHaveValue('read');
	await shot(a, 'org-share');
	await a.keyboard.press('Escape');

	await reopenHome(b);
	await expect(vaultButton(b, VAULT_1)).toBeVisible();
	await vaultButton(b, VAULT_1).click();
	await row(b, ITEM).click();
	await expect(b.getByTestId('item-detail')).toBeVisible();
	await expect(b.getByTestId('edit')).toHaveCount(0);
	await expect(b.getByTestId('trash')).toHaveCount(0);
	await expect(b.getByTestId('vault-share')).toHaveCount(0);
	await shot(b, 'org-read-only');
});

test('A promotes B to admin: B waits until A syncs, then sees every org vault; the audit log shows orgkey.grant', async () => {
	// A second vault that B has no grant on.
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT_2);
	await a.getByTestId('vault-submit').click();
	await expect(vaultButton(a, VAULT_2)).toBeVisible();
	await reopenHome(b);
	await expect(vaultButton(b, VAULT_2)).toHaveCount(0);

	await openOrg(a);
	// A online would answer the key request at once; hold it back, as if
	// no admin were online, so the waiting state can be seen.
	await a.route('**/api/v1/key-requests**', (route) => route.abort());
	await memberRow(a).getByTestId('member-role').selectOption('admin');
	await expect(memberRow(a).getByTestId('member-role')).toHaveValue('admin');

	// B unlocks: promoted, but the org key is not theirs yet.
	await b.reload();
	await unlock(b, MASTER_PASSWORD);
	await openOrg(b);
	await expect(b.getByTestId('org-wait')).toBeVisible();
	await expect(vaultButton(b, VAULT_2)).toHaveCount(0);
	await shot(b, 'org-waiting');

	// A comes back (a page load and unlock syncs) and confirms the request.
	await a.unroute('**/api/v1/key-requests**');
	await a.reload();
	await unlock(a, MASTER_PASSWORD);
	await openOrg(a);
	await expect(memberRow(a).getByTestId('member-status')).toHaveText('ready');
	await a.getByRole('tab', { name: 'Audit log' }).click();
	await expect(a.getByText('Organisation key shared').first()).toBeVisible();

	// B's next unlock opens the org key: every org vault, through the org.
	await reopenHome(b);
	await expect(vaultButton(b, VAULT_1)).toBeVisible();
	await vaultButton(b, VAULT_2).click();
	await expect(b.getByTestId('vault-share')).toBeVisible();
	await shot(b, 'org-admin');
});

test("A removes B: B loses the org vaults after the next sync and A's client rotates the keys by itself", async () => {
	await a.getByRole('tab', { name: 'Members' }).click();
	await memberRow(a).getByTestId('member-remove').click();
	await a
		.getByRole('alertdialog')
		.getByRole('button', { name: 'Remove', exact: true })
		.click();
	await expect(memberRow(a)).toHaveCount(0);

	await reopenHome(b);
	await expect(group(b)).toHaveCount(0);
	await expect(list(b).getByRole('link', { name: ITEM })).toHaveCount(0);

	await backToVault(a);
	// Since 2b the open client rotates the org key and the vault itself: the
	// hint ("Rotation recommended") is gone once the rotation is finished.
	await expect
		.poll(
			async () => {
				const sync = (await (
					await a.request.get('/api/v1/sync')
				).json()) as {
					vaults: {
						orgId: string | null;
						keyVersion: number;
						keyStale: boolean;
					}[];
				};
				const v = sync.vaults.find((x) => x.orgId === orgId)!;
				return v.keyVersion > 1 && !v.keyStale;
			},
			{ timeout: 60_000 }
		)
		.toBe(true);
	await a.reload();
	await unlock(a, MASTER_PASSWORD);
	await vaultButton(a, VAULT_1).click();
	await expect(a.getByTestId('vault-stale')).toHaveCount(0);
	await expect(row(a, ITEM)).toBeVisible();
	await shot(a, 'org-rotated');
});
