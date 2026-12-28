import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase, grantVersions } from './database';
import {
	GUEST,
	backToVault,
	begin,
	boardShot,
	createOrg,
	invite,
	join,
	link,
	newItem,
	openOrg,
	openTeam,
	quietStart,
	row,
	save,
	shot,
	test,
	watchCsp,
	expectShareable,
	openShare,
} from './helpers';

// Three accounts, one organisation: a team with a vault, a member added while
// the owner's client is away, a removal and the rotation that follows, done
// by another client. All through the real server.
const THIRD = 'third@example.test';
const ORG = 'Team-Org-Marker';
const TEAM = 'Team-Marker';
const VAULT = 'Team-Vault-Marker';
// Its row without the hint: only the name and the number of its entries.
const VAULT_ROW = /^Team-Vault-Marker\s*\d*$/;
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
	quietStart();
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

async function addToTeam(page: Page, email: string) {
	await page
		.locator('li', { hasText: email })
		.getByRole('button', { name: 'Add', exact: true })
		.click();
	await expect(teamMember(page, email)).toBeVisible();
}

test('A creates the organisation and B and C join', async () => {
	// Waits for the org key, made in the background, before inviting.
	orgId = await createOrg(a, ORG);
	const linkB = await invite(a, GUEST);
	await join(b, linkB, GUEST, ORG);
	const linkC = await invite(a, THIRD);
	await join(c, linkC, THIRD, ORG);
});

test('A creates a team with B and an org vault with an item and one changed version, and grants it to the team with manage', async () => {
	await begin(a);
	await openOrg(a, ORG, 'Teams');
	await a.getByTestId('team-create-name').fill(TEAM);
	await a.getByTestId('team-create').click();
	await expect(a.getByRole('dialog', { name: TEAM })).toBeVisible();
	await addToTeam(a, GUEST);
	await shot(a, 'team');
	await a.getByRole('button', { name: 'Done', exact: true }).click();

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

	await openShare(a);
	const dialog = a.getByRole('dialog');
	await dialog.getByTestId('share-role').selectOption('manage');
	await dialog
		.locator('[data-testid^="team-candidate-"]', { hasText: TEAM })
		.getByRole('button', { name: 'Add' })
		.click();
	await expect(
		dialog.locator('[data-testid^="grant-team-"]').getByTestId('grant-role')
	).toHaveValue('manage');
	await a.keyboard.press('Escape');

	// A's next unlock hands B the team key; B then opens the vault.
	await begin(a);
	await openTeam(a, ORG, TEAM);
	await expect(teamMember(a, GUEST).getByTestId('tm-status')).toHaveText(
		'ready'
	);
	await begin(b);
	await vaultButton(b, VAULT).click();
	await row(b, ITEM).click();
	await expect(b.getByTestId('item-detail')).toBeVisible();
	await expectShareable(b, true);
	await shot(b, 'team-vault');

	const sync = await getJson<SyncBody>(a, '/api/v1/sync');
	vaultId = sync.vaults.find((v) => v.orgId === orgId)!.id;
	expect(vaultId).toBeTruthy();
});

test('A adds C while its client fulfils no requests: C gets the team key from B without a click and reads the item', async () => {
	// A's client is away: it answers no key requests.
	await a.route('**/api/v1/key-requests**', (route) => route.abort());
	await begin(a);
	await openTeam(a, ORG, TEAM);
	await addToTeam(a, THIRD);
	await expect(teamMember(a, THIRD).getByTestId('tm-status')).toHaveText(
		'waiting for the team key'
	);

	// B's unlock fulfils the request; C polls its way in by unlocking.
	await begin(b);
	await expect(async () => {
		await begin(c);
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
	await begin(c);
	await expect(vaultButton(c, VAULT)).toHaveCount(0);

	// Slow B's item batches down so the progress can be seen.
	await b.route('**/api/v1/vaults/*/rotation/items**', async (route) => {
		await new Promise((r) => setTimeout(r, 1_500));
		await route.continue();
	});
	await begin(b);
	await expect(group(b).getByTestId('rotation-status')).toContainText(
		'Rotation running',
		{ timeout: 30_000 }
	);
	await shot(b, 'rotation-running');
	await boardShot(b, 'Rotation');
	await expect(group(b).getByTestId('rotation-status')).toHaveCount(0, {
		timeout: 60_000,
	});
	await expect(group(b).getByRole('button', { name: VAULT_ROW })).toBeVisible(
		{ timeout: 60_000 }
	);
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
	await begin(a);
	await expect(
		group(a).getByRole('button', { name: VAULT_ROW })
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
		await begin(page);
		await link(page, 'Security report').click();
		await expect(page.getByTestId('count-exposed')).toHaveText('1');
		await expect(
			exposed(page).getByRole('listitem').filter({ hasText: ITEM })
		).toBeVisible();
	}
	await shot(b, 'exposed');

	// B changes the password after the exit.
	await begin(b);
	await row(b, ITEM).click();
	await b.getByTestId('edit').click();
	await b.getByTestId('value-password').fill(PASSWORD_3);
	await save(b);

	for (const page of [b, a]) {
		await begin(page);
		await link(page, 'Security report').click();
		await expect(page.getByTestId('health-summary')).toBeVisible();
		await expect(page.getByTestId('count-exposed')).toHaveText('0');
		await expect(exposed(page)).toHaveCount(0);
	}
});
