import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	begin,
	createOrg,
	link,
	list,
	newItem,
	quietStart,
	row,
	save,
	shot,
	test,
	watchCsp,
} from './helpers';

// Multi-selection with a bulk move into another vault (the item key is
// wrapped anew, the item still opens after a fresh unlock), a move back by
// drag and drop, and merging two duplicates into one item.
const ORG = 'Bulk-Org-Marker';
const VAULT = 'Bulk-Vault-Marker';
const MOVE_A = 'Bulk-Move-A';
const MOVE_B = 'Bulk-Move-B';
const DUP_OLD = 'Bulk-Dup-Old';
const DUP_NEW = 'Bulk-Dup-New';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let context: BrowserContext | undefined;
let a: Page;
let orgId = '';
let vaultId = '';
let moveId = '';
const csp: string[] = [];

type SyncBody = {
	vaults: { id: string; orgId: string | null; data: boolean }[];
	items: {
		id: string;
		vaultId: string;
		deletedAt: string | null;
		keyStale: boolean;
	}[];
};
const sync = async () =>
	(await (await a.request.get('/api/v1/sync')).json()) as SyncBody;
const vaultOf = async (title: string) => {
	await row(a, title).click();
	await expect(a.getByTestId('item-detail')).toContainText(title);
	const id = a.url().split('/').pop()!;
	return (await sync()).items.find((i) => i.id === id)!.vaultId;
};
const vaultButton = () =>
	a.getByTestId(`group-${orgId}`).getByRole('button', { name: VAULT });
const privateButton = () =>
	a.getByTestId('group-private').getByRole('button').first();

async function login(title: string, password: string, user = 'alice') {
	await newItem(a, 'login', title);
	await a.getByTestId('value-username').fill(`${user}@example.test`);
	await a.getByTestId('value-url').fill('https://mail.example.test/login');
	await a.getByTestId('value-password').fill(password);
	await save(a);
}

test.beforeAll(async ({ browser }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	context = await browser.newContext();
	a = await context.newPage();
	await watchCsp(a, csp);
});
test.afterEach(() => {
	expect(csp.splice(0)).toEqual([]);
});
test.afterAll(async () => {
	await context?.close();
	context = undefined;
});

test('A creates an org vault and four logins in the private vault', async () => {
	orgId = await createOrg(a, ORG);
	await begin(a);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await expect(vaultButton()).toBeVisible();
	vaultId = (await sync()).vaults.find(
		(v) => v.orgId === orgId && !v.data
	)!.id;
	await link(a, 'All items').click();
	await login(MOVE_A, 'Move-Pw-1', 'bob');
	await login(MOVE_B, 'Move-Pw-2', 'carol');
	await login(DUP_OLD, 'Dup-Pw-Old');
	await login(DUP_NEW, 'Dup-Pw-New');
	expect(await vaultOf(MOVE_A)).not.toBe(vaultId);
});

test('two items picked with Ctrl+click move into the org vault and still open after a new unlock', async () => {
	await row(a, MOVE_A).click({ modifiers: ['ControlOrMeta'] });
	await row(a, MOVE_B).click({ modifiers: ['ControlOrMeta'] });
	await expect(a.getByTestId('bulk-count')).toHaveText('2 items selected');
	// Shift+click on a box picks the range from there, in every browser.
	const line = (title: string) =>
		a.getByRole('listitem').filter({ hasText: title });
	const box = (title: string) =>
		line(title).locator('label:has([data-testid=item-pick])');
	await box(MOVE_A).click();
	await box(MOVE_B).click();
	await expect(a.getByTestId('bulk-count')).toHaveText('');
	// With none picked the box shows in place of the picture on hover only.
	await a.mouse.move(0, 0);
	await expect(box(MOVE_A)).toHaveCSS('opacity', '0');
	await line(MOVE_A).hover();
	await expect(box(MOVE_A)).toHaveCSS('opacity', '1');
	await box(MOVE_A).click();
	await box(MOVE_B).click({ modifiers: ['Shift'] });
	await expect(a.getByTestId('bulk-count')).toHaveText('2 items selected');
	await shot(a, 'bulk-selection');
	await a.getByTestId('bulk-vault').click();
	await a.getByTestId('bulk-target').selectOption(vaultId);
	await shot(a, 'bulk-vault');
	await a.getByTestId('bulk-confirm').click();
	await expect
		.poll(async () =>
			(await sync()).items.filter((i) => i.vaultId === vaultId)
		)
		.toHaveLength(2);
	// The moved items get new item keys (the private vault's readers held
	// the old ones): A's client rotates them after its next unlock.
	expect(
		(await sync()).items.filter((i) => i.vaultId === vaultId && i.keyStale)
	).toHaveLength(2);
	await begin(a);
	await expect
		.poll(
			async () =>
				(await sync()).items.filter(
					(i) => i.vaultId === vaultId && i.keyStale
				).length,
			{ timeout: 60_000 }
		)
		.toBe(0);
	// A fresh unlock opens them with the org vault's key.
	await begin(a);
	await vaultButton().click();
	await expect(row(a, MOVE_A)).toBeVisible();
	await expect(row(a, MOVE_B)).toBeVisible();
	await row(a, MOVE_A).click();
	await expect(a.getByTestId('item-detail')).toContainText(MOVE_A);
	moveId = a.url().split('/').pop()!;
	await expect(a.getByTestId('field-username')).toContainText(
		'bob@example.test'
	);
});

test('dragging an item onto the private vault moves it back', async () => {
	const privateId = (await sync()).vaults.find(
		(v) => !v.orgId && !v.data
	)!.id;
	await row(a, MOVE_A).dragTo(privateButton());
	await expect
		.poll(
			async () =>
				(await sync()).items.find((i) => i.id === moveId)?.vaultId
		)
		.toBe(privateId);
	await expect(list(a).getByRole('link', { name: MOVE_A })).toHaveCount(0);
});

test('two duplicates are merged after a preview: one item keeps both passwords, the other goes to the trash', async () => {
	await a.getByRole('link', { name: 'Duplicates' }).click();
	const group = a.getByTestId('duplicate-group');
	await expect(group).toHaveCount(1);
	await expect(group.getByTestId('duplicate-title')).toHaveText([
		DUP_OLD,
		DUP_NEW,
	]);
	await group.getByTestId('duplicate-preview').click();
	await expect(group.getByTestId('duplicate-change')).toContainText([
		'has another value',
	]);
	await shot(a, 'duplicates-preview');
	await group.getByTestId('duplicate-merge').click();
	await expect(a.getByTestId('duplicates-merged')).toContainText('Merged.');
	await expect(a.getByTestId('duplicates-none')).toBeVisible();

	await a.getByRole('link', { name: 'Open item' }).click();
	await expect(a.getByTestId('item-detail')).toContainText(DUP_NEW);
	await expect(a.getByTestId('item-detail')).toContainText(
		`From “${DUP_OLD}”`
	);
	await link(a, 'Trash').click();
	await expect(row(a, DUP_OLD)).toBeVisible();
	await expect(row(a, DUP_NEW)).toHaveCount(0);
});
