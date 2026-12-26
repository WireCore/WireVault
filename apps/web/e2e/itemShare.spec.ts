import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	GUEST,
	backToVault,
	begin,
	createOrg,
	invite,
	join,
	link,
	list,
	newItem,
	openOrg,
	quietStart,
	row,
	save,
	shot,
	test,
	watchCsp,
} from './helpers';

// Two accounts, one organisation: A shares one item of an org vault with B
// (write), B edits it under "Shared with me", A revokes, B loses it and A's
// client gives the item a new key. All through the real server.
const ORG = 'Item-Share-Org-Marker';
const VAULT = 'Item-Share-Vault-Marker';
const ITEM = 'Item-Share-Marker';
const USER_A = 'alice-share-user';
const USER_B = 'bob-share-user';

test.describe.configure({ mode: 'serial' });
test.setTimeout(150_000);

let contexts: BrowserContext[] = [];
let a: Page;
let b: Page;
let orgId = '';
let itemId = '';
const csp: string[] = [];

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	const pages: Page[] = [];
	for (let i = 0; i < 2; i++) {
		const context = await browser.newContext();
		contexts.push(context);
		const page = await context.newPage();
		await watchCsp(page, csp);
		pages.push(page);
	}
	[a, b] = pages;
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	for (const context of contexts) await context.close();
	contexts = [];
});

type SyncBody = {
	items: { id: string; itemKeyVersion: number; keyStale?: boolean }[];
	shared?: {
		id: string;
		revision: number;
		schemaVersion: number;
		data: string;
	}[];
};
const sync = async (page: Page) =>
	(await (await page.request.get('/api/v1/sync')).json()) as SyncBody;
const vaultButton = (page: Page) =>
	page.getByTestId(`group-${orgId}`).getByRole('button', { name: VAULT });
// B's grant, and B as a recipient without one.
const grantRow = (page: Page) =>
	page
		.getByRole('dialog')
		.locator('li[data-testid^="item-grant-"]', { hasText: GUEST });
const candidateRow = (page: Page) =>
	page
		.getByRole('dialog')
		.locator('li[data-testid^="item-candidate-"]', { hasText: GUEST });

test('A creates the organisation and B joins', async () => {
	orgId = await createOrg(a, ORG);
	const inviteLink = await invite(a, GUEST);
	await join(b, inviteLink, GUEST, ORG);
});

test('A shares one item of an org vault with B with write; the grant shows the fingerprint of B’s key', async () => {
	await begin(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a).click();
	await newItem(a, 'login', ITEM);
	await a.getByTestId('value-username').fill(USER_A);
	await save(a);
	itemId = a.url().split('/').pop()!;

	await a.getByTestId('item-share').click();
	await a
		.getByRole('dialog')
		.getByTestId('item-share-role')
		.selectOption('write');
	// At 360 px the whole fingerprint of the candidate is there, not cut.
	await a.setViewportSize({ width: 360, height: 780 });
	const print = candidateRow(a).getByTestId('fingerprint');
	await expect(print).toHaveText(/^[0-9a-f ]{39}$/);
	expect(
		await print.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)
	).toBe(true);
	expect(
		await a.evaluate(
			() => document.documentElement.scrollWidth <= window.innerWidth
		)
	).toBe(true);
	await shot(a, 'item-share-360');
	await a.setViewportSize({ width: 1280, height: 720 });
	await candidateRow(a).getByRole('button', { name: 'Share with' }).click();
	await expect(grantRow(a).getByTestId('item-grant-role')).toHaveValue(
		'write'
	);
	await expect(grantRow(a).getByTestId('fingerprint')).toHaveText(
		/^[0-9a-f ]{39}$/
	);
	await shot(a, 'item-share');
	await a.keyboard.press('Escape');
});

test('B finds it under "Shared with me" with its origin, reads it, edits a field and saves', async () => {
	await begin(b);
	// Only through the grant: B has no access to the vault.
	await expect(vaultButton(b)).toHaveCount(0);
	await link(b, 'Shared with me').click();
	await expect(list(b).getByTestId('item-shared')).toHaveText('shared');
	const origin = list(b).getByTestId('shared-origin');
	await expect(origin).toContainText(`from ${ORG} (write)`);
	// The fingerprint is computed after render; wait for it, not the placeholder.
	await expect(origin.getByTestId('fingerprint')).toHaveText(
		/^[0-9a-f ]{39}$/
	);
	const sharerKey = (
		await origin.getByTestId('fingerprint').innerText()
	).trim();
	await shot(b, 'shared-with-me');

	await row(b, ITEM).click();
	await expect(b.getByTestId('field-username')).toContainText(USER_A);
	// A grantee never trashes, reshares or files the item.
	await expect(b.getByTestId('item-more')).toHaveCount(0);
	await expect(b.getByTestId('item-share')).toHaveCount(0);
	await expect(b.getByTestId('item-favorite')).toHaveCount(0);
	await b.getByTestId('edit').click();
	await b.getByTestId('value-username').fill(USER_B);
	await save(b);
	await expect(b.getByTestId('field-username')).toContainText(USER_B);

	// The sharer's fingerprint is the one of A's key in the member list.
	await openOrg(b, ORG);
	await expect(
		b.getByTestId(`member-${ADMIN}`).getByTestId('fingerprint')
	).toHaveText(sharerKey);
	await backToVault(b);
});

test('A sees the change and revokes the grant after a warning', async () => {
	await begin(a);
	await vaultButton(a).click();
	await row(a, ITEM).click();
	await expect(a.getByTestId('field-username')).toContainText(USER_B);

	// Held back, so the item's pending new key can be seen.
	const rotation = `**/api/v1/items/${itemId}/rotation`;
	await a.route(rotation, (route) => route.abort());
	await a.getByTestId('item-share').click();
	await grantRow(a).getByTestId('item-grant-remove').click();
	const confirm = a.getByRole('alertdialog');
	await expect(confirm).toContainText('the item gets a new key');
	await confirm.getByRole('button', { name: 'Revoke', exact: true }).click();
	await expect(grantRow(a)).toHaveCount(0);
	await expect(candidateRow(a)).toBeVisible();
	await expect(a.getByRole('dialog')).toContainText(
		'This item is not shared with anyone.'
	);
	await a.keyboard.press('Escape');
	await expect(a.getByTestId('rotation-status')).toHaveText(
		'Rotation pending'
	);
	await a.unroute(rotation);
});

test('B no longer sees the item after a reload', async () => {
	await begin(b);
	await link(b, 'Shared with me').click();
	await expect(row(b, ITEM)).toHaveCount(0);
	await link(b, 'All items').click();
	await expect(row(b, ITEM)).toHaveCount(0);
	expect((await sync(b)).shared ?? []).toEqual([]);
});

test("A's client gives the item a new key by itself", async () => {
	await begin(a);
	await expect
		.poll(
			async () => {
				const item = (await sync(a)).items.find((i) => i.id === itemId);
				return [item?.itemKeyVersion, !!item?.keyStale];
			},
			{ timeout: 60_000 }
		)
		.toEqual([2, false]);
	await vaultButton(a).click();
	await row(a, ITEM).click();
	await expect(a.getByTestId('field-username')).toContainText(USER_B);
	await expect(a.getByTestId('rotation-status')).toHaveCount(0);
});

test('A shares the item again with read only', async () => {
	await a.getByTestId('item-share').click();
	await a
		.getByRole('dialog')
		.getByTestId('item-share-role')
		.selectOption('read');
	await candidateRow(a).getByRole('button', { name: 'Share with' }).click();
	await expect(grantRow(a).getByTestId('item-grant-role')).toHaveValue(
		'read'
	);
	await a.keyboard.press('Escape');
});

test('B reads it without edit or upload, and the server refuses a write', async () => {
	await begin(b);
	await link(b, 'Shared with me').click();
	await expect(list(b).getByTestId('shared-origin')).toContainText(
		`from ${ORG} (read)`
	);
	await row(b, ITEM).click();
	await expect(b.getByTestId('field-username')).toContainText(USER_B);
	await expect(b.getByTestId('attachments')).toBeVisible();
	await expect(b.getByTestId('edit')).toHaveCount(0);
	await expect(b.getByTestId('attachment-add')).toHaveCount(0);
	await expect(b.getByTestId('item-more')).toHaveCount(0);

	// The UI only hides it: the server is what refuses.
	const item = (await sync(b)).shared?.find((i) => i.id === itemId);
	expect(item).toBeDefined();
	const response = await b.request.put(`/api/v1/items/${itemId}`, {
		headers: {
			'if-match': `"${item!.revision}"`,
			origin: 'http://localhost:8080',
		},
		data: { data: item!.data, schemaVersion: item!.schemaVersion },
	});
	expect(response.status()).toBe(403);
	expect(((await response.json()) as { code: string }).code).toBe('A-NATR');
});
