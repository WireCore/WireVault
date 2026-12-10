import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase, grantVersions } from './database';
import {
	ADMIN,
	GUEST,
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	authTimes,
	link,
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

// Three accounts, one organisation: a team with a vault, a member added while
// the owner's client is away, a removal and the rotation that follows, done
// by another client. All through the real server.
const THIRD = 'third@example.test';
const ORG = 'Team-Org-Marker';
const TEAM = 'Team-Marker';
const VAULT = 'Team-Vault-Marker';
const ITEM = 'Team-Item-Marker';
const PASSWORD_1 = 'Old-Pw!4f7Qz9Lm2Xv-one';
const PASSWORD_2 = 'Old-Pw!4f7Qz9Lm2Xv-two';
const PASSWORD_3 = 'New-Pw#8kT3rNw5Yb1-three';
const ROTATION_CALLS =
	/\/api\/v1\/(vaults\/[^/]+\/rotation|teams\/[^/]+\/rotation|orgs\/[^/]+\/keys\/rekey)/;

test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

let contexts: BrowserContext[] = [];
let a: Page;
let b: Page;
let c: Page;
let orgId = '';
let vaultId = '';
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	authTimes.push(Date.now(), Date.now());
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	const pages: Page[] = [];
	for (let i = 0; i < 3; i++) {
		const context = await browser.newContext();
		contexts.push(context);
		const page = await context.newPage();
		await watchCsp(page, csp);
		pages.push(page);
	}
	[a, b, c] = pages;
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	for (const context of contexts) await context.close();
	contexts = [];
});

// The parts of the API answers this spec reads.
type SyncBody = {
	vaults: {
		id: string;
		orgId: string | null;
		keyVersion: number;
		keyStale: boolean;
		rotating: unknown;
	}[];
	items: { vaultId: string; vaultKeyVersion: number }[];
};
async function getJson<T>(page: Page, url: string) {
	return (await (await page.request.get(url)).json()) as T;
}

const group = (page: Page) => page.getByTestId(`group-${orgId}`);
const vaultButton = (page: Page, name: string | RegExp) =>
	group(page).getByRole('button', { name });
const teamMember = (page: Page, email: string) =>
	page
		.locator('[data-testid^="tm-"]')
		.filter({ has: page.getByTestId('tm-status') })
		.filter({ hasText: email });

// Reload locks the vault; unlocking syncs, which also fulfils key requests.
async function reopenHome(page: Page) {
	await page.goto('/');
	await unlock(page, MASTER_PASSWORD);
	await expect(page.getByTestId('new-item')).toBeVisible();
}
async function openTeam(page: Page) {
	await page.getByRole('link', { name: 'Organisations' }).click();
	await page.getByRole('link', { name: ORG }).click();
	await page.getByRole('tab', { name: 'Teams' }).click();
	await page.getByRole('button', { name: TEAM, exact: true }).click();
	await expect(page.getByTestId('team-name')).toHaveText(TEAM);
}
async function backToVault(page: Page) {
	// Org page, then the org list, then the vault.
	await page.getByRole('button', { name: 'Back', exact: true }).click();
	await page.getByRole('button', { name: 'Back', exact: true }).click();
}
async function addToTeam(page: Page, email: string) {
	await page
		.locator('li', { hasText: email })
		.getByRole('button', { name: 'Add', exact: true })
		.click();
	await expect(teamMember(page, email)).toBeVisible();
}

// The owner invites by link (no SMTP on the e2e server); the invitee
// registers through it, sets up keys and joins.
async function invite(page: Page, email: string) {
	await page.getByTestId('invite-email').fill(email);
	await page.getByTestId('invite-role').selectOption('member');
	await page.getByTestId('invite-submit').click();
	const text = await page.getByTestId(`invitation-${email}`).innerText();
	return /\S*\/invite\/org\/\S+/.exec(text)![0];
}
async function join(page: Page, inviteLink: string, email: string) {
	await page.goto(inviteLink);
	await expect(page.getByTestId('invite-summary')).toContainText(ORG);
	await expect(page.getByLabel('Email')).toHaveValue(email);
	await pace();
	await page
		.getByLabel('Login password', { exact: true })
		.fill(LOGIN_PASSWORD);
	await page
		.getByRole('button', { name: 'Create account', exact: true })
		.click();
	await expect(page).toHaveURL(/\/master-password\?to=/);
	await page
		.getByLabel('Master password', { exact: true })
		.fill(MASTER_PASSWORD);
	await page.getByLabel('Repeat master password').fill(MASTER_PASSWORD);
	await page.getByRole('button', { name: 'Set master password' }).click();
	await expect(page).toHaveURL(/\/recovery-codes/);
	await page.getByText('I have stored the codes safely').click();
	await page.getByRole('button', { name: 'Continue' }).click();
	await expect(page).toHaveURL(/\/invite\/org\//);
	await page.getByTestId('invite-join').click();
	await expect(page).toHaveURL(`http://localhost:8080/orgs/${orgId}`);
	// The next unlock's sync creates the membership key.
	await reopenHome(page);
}

test('A creates the organisation and B and C join', async () => {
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

	// The org key is made in the background; wait for it before inviting.
	await a.getByRole('tab', { name: 'Settings' }).click();
	await expect(
		a.locator('[data-testid=fingerprint]:visible').first()
	).toHaveText(/^[0-9a-f ]{39}$/);
	await a.getByRole('tab', { name: 'Invitations' }).click();
	const linkB = await invite(a, GUEST);
	await join(b, linkB, GUEST);
	const linkC = await invite(a, THIRD);
	await join(c, linkC, THIRD);
});

test('A creates a team with B and an org vault with an item and one changed version, and grants it to the team with manage', async () => {
	await reopenHome(a);
	await a.getByRole('link', { name: 'Organisations' }).click();
	await a.getByRole('link', { name: ORG }).click();
	await a.getByRole('tab', { name: 'Teams' }).click();
	await a.getByTestId('team-create-name').fill(TEAM);
	await a.getByTestId('team-create').click();
	await expect(a.getByTestId('team-name')).toHaveText(TEAM);
	await addToTeam(a, GUEST);
	await shot(a, 'team');

	await backToVault(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a, VAULT).click();
	await newItem(a, 'login', ITEM);
	await a.getByTestId('value-password').fill(PASSWORD_1);
	await save(a);
	// The changed password is the version in the history.
	await a.getByTestId('edit').click();
	await a.getByTestId('value-password').fill(PASSWORD_2);
	await save(a);

	await a.getByTestId('vault-share').click();
	const dialog = a.getByRole('dialog');
	await dialog.getByTestId('share-role').selectOption('manage');
	await dialog
		.locator('li', { hasText: `${TEAM} (Team)` })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(
		dialog.locator('[data-testid^="grant-team-"]').getByTestId('grant-role')
	).toHaveValue('manage');
	await a.keyboard.press('Escape');

	// A's next unlock hands B the team key; B then opens the vault.
	await reopenHome(a);
	await openTeam(a);
	await expect(teamMember(a, GUEST).getByTestId('tm-status')).toHaveText(
		'ready'
	);
	await reopenHome(b);
	await vaultButton(b, VAULT).click();
	await row(b, ITEM).click();
	await expect(b.getByTestId('item-detail')).toBeVisible();
	await expect(b.getByTestId('vault-share')).toBeVisible();
	await shot(b, 'team-vault');

	const sync = await getJson<SyncBody>(a, '/api/v1/sync');
	vaultId = sync.vaults.find((v) => v.orgId === orgId)!.id;
	expect(vaultId).toBeTruthy();
});

test('A adds C while its client fulfils no requests: C gets the team key from B without a click and reads the item', async () => {
	// A's client is away: it answers no key requests.
	await a.route('**/api/v1/key-requests**', (route) => route.abort());
	await reopenHome(a);
	await openTeam(a);
	await addToTeam(a, THIRD);
	await expect(teamMember(a, THIRD).getByTestId('tm-status')).toHaveText(
		'waiting for the team key'
	);

	// B's unlock fulfils the request; C polls its way in by unlocking.
	await reopenHome(b);
	await expect(async () => {
		await reopenHome(c);
		await expect(vaultButton(c, VAULT)).toBeVisible({ timeout: 1_000 });
	}).toPass({ timeout: 60_000 });
	await vaultButton(c, VAULT).click();
	await row(c, ITEM).click();
	await expect(c.getByTestId('item-detail')).toBeVisible();
	await shot(c, 'team-added');
});

test('A removes C from the team: C loses access at once, B rotates while A is blocked, and the vault carries no hint afterwards', async () => {
	// Nobody but B may rotate in this step.
	await a.route(ROTATION_CALLS, (route) => route.abort());
	await teamMember(a, THIRD).getByTestId('tm-remove').click();
	await expect(teamMember(a, THIRD)).toHaveCount(0);

	// No access any more, also for a session that is still open.
	expect(
		(await c.request.get(`/api/v1/vaults/${vaultId}/items`)).status()
	).toBe(404);
	await reopenHome(c);
	await expect(vaultButton(c, VAULT)).toHaveCount(0);

	// Slow B's item batches down so the progress can be seen.
	await b.route('**/api/v1/vaults/*/rotation/items**', async (route) => {
		await new Promise((r) => setTimeout(r, 1_500));
		await route.continue();
	});
	await reopenHome(b);
	await expect(group(b).getByTestId('rotation-status')).toContainText(
		'Rotation running',
		{ timeout: 30_000 }
	);
	await shot(b, 'rotation-running');
	await expect(
		group(b).getByRole('button', { name: VAULT, exact: true })
	).toBeVisible({ timeout: 60_000 });
	await expect(b.getByText('Rotation recommended')).toHaveCount(0);
	await expect(b.getByText(/Rotation running/)).toHaveCount(0);
	await b.unroute('**/api/v1/vaults/*/rotation/items**');

	// B rotated the team key too, and A sees nothing left to rotate.
	await expect
		.poll(async () => {
			const teams = await getJson<
				{
					name: string;
					key: { keyId: number; stale: boolean } | null;
				}[]
			>(b, `/api/v1/orgs/${orgId}/teams`);
			return teams.find((t) => t.name === TEAM)?.key;
		})
		.toMatchObject({ keyId: 2, stale: false });
	await reopenHome(a);
	await expect(
		group(a).getByRole('button', { name: VAULT, exact: true })
	).toBeVisible();
	await expect(a.getByText('Rotation recommended')).toHaveCount(0);
});

test('the old vault key version has no grants left and all items are on the new version', async () => {
	// The completion may still be on its way.
	await expect(async () => {
		const sync = await getJson<SyncBody>(b, '/api/v1/sync');
		const vault = sync.vaults.find((v) => v.id === vaultId)!;
		expect(vault.keyVersion).toBe(2);
		expect(vault.rotating).toBeNull();
		expect(vault.keyStale).toBe(false);
		const items = sync.items.filter((i) => i.vaultId === vaultId);
		expect(items.length).toBeGreaterThan(0);
		for (const i of items) expect(i.vaultKeyVersion).toBe(2);

		const grants = await getJson<{ keyVersion: number }[]>(
			b,
			`/api/v1/vaults/${vaultId}/grants`
		);
		expect(grants.length).toBeGreaterThan(0);
		for (const g of grants) expect(g.keyVersion).toBe(2);
		expect(await grantVersions(vaultId)).toEqual([2]);
	}).toPass({ timeout: 30_000 });
});

test('the report shows "Change after exit" with the item at A and B, and it disappears after changing the password', async () => {
	await a.unroute(ROTATION_CALLS);
	await a.unroute('**/api/v1/key-requests**');
	const exposed = (page: Page) => page.getByTestId('list-exposed');
	for (const page of [a, b]) {
		await reopenHome(page);
		await link(page, 'Security report').click();
		await expect(page.getByTestId('count-exposed')).toHaveText('1');
		await expect(
			exposed(page).getByRole('link', { name: ITEM })
		).toBeVisible();
	}
	await shot(b, 'exposed');

	// B changes the password after the exit.
	await reopenHome(b);
	await row(b, ITEM).click();
	await b.getByTestId('edit').click();
	await b.getByTestId('value-password').fill(PASSWORD_3);
	await save(b);

	for (const page of [b, a]) {
		await reopenHome(page);
		await link(page, 'Security report').click();
		await expect(page.getByTestId('health-summary')).toBeVisible();
		await expect(page.getByTestId('count-exposed')).toHaveCount(0);
		await expect(exposed(page)).toHaveCount(0);
	}
});
