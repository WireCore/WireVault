import { execFileSync } from 'node:child_process';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	GUEST,
	allMembersKey,
	begin,
	createOrg,
	invite,
	join,
	list,
	newFolder,
	newItem,
	openFolders,
	openShare,
	quietStart,
	row,
	save,
	share,
	test,
	treeNode,
	vaultMenu,
	watchCsp,
} from './helpers';

// The folders of an organisation's vault for its owner, a writer and a reader,
// and after the vault key rotated because the writer lost access.
const THIRD = 'third@example.test';
const ORG = 'Shared-Folder-Org';
const VAULT = 'Shared-Folder-Vault';
const ITEM = 'Shared-Folder-Item';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

let contexts: BrowserContext[] = [];
// A owns the org, B may write its vault, C may read it.
let a: Page;
let b: Page;
let c: Page;
let orgId = '';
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

const group = (page: Page) => page.getByTestId(`group-${orgId}`);
const vaultButton = (page: Page) =>
	group(page).locator('[data-testid^="vault-"][aria-pressed]');
const folders = (page: Page) => group(page).locator('[data-testid^="folder-"]');

/// Unlocks anew and opens the whole tree, each folder with the number of its
/// entries: `Firewalls` and `others` hang from `Netzwerk`, the entry lies in
/// `Firewalls`.
async function expectTree(page: Page, others: string[] = []) {
	await begin(page);
	await expect(vaultButton(page)).toContainText(VAULT);
	await vaultButton(page).click();
	await openFolders(page);
	await expect(folders(page)).toHaveText(['Netzwerk1']);
	await group(page).locator('[data-part="branch-indicator"]').click();
	await expect(folders(page)).toHaveText([
		'Netzwerk1',
		'Firewalls1',
		...others,
	]);
	await treeNode(page, 'Firewalls').click();
	await row(page, ITEM).click();
	await expect(page.getByTestId('item-path')).toContainText(
		`${VAULT}NetzwerkFirewalls`
	);
}

test('A shares a vault with folders: B may write, C may read', async () => {
	orgId = await createOrg(a, ORG);
	await join(b, await invite(a, GUEST), GUEST);
	await join(c, await invite(a, THIRD), THIRD);
	// A's unlock makes the keys the vault is shared with.
	await allMembersKey(a, ORG);
	await a.getByTestId(`vault-new-${orgId}`).click();
	await a.getByTestId('vault-name').fill(VAULT);
	await a.getByTestId('vault-submit').click();
	await vaultButton(a).click();
	await share(a, GUEST, 'write');
	await share(a, THIRD, 'read');
	await newFolder(a, 'Netzwerk');
	await treeNode(a, 'Netzwerk').click();
	await newFolder(a, 'Firewalls');
});

test('B sees the tree, adds a folder and puts an entry into one', async () => {
	await begin(b);
	await vaultButton(b).click();
	await newItem(b, 'note', ITEM);
	await save(b);
	await b
		.getByTestId('item-folder')
		.selectOption({ label: 'Netzwerk / Firewalls' });
	await expect(b.getByTestId('item-path')).toContainText('NetzwerkFirewalls');
	await expectTree(b);

	await treeNode(b, 'Netzwerk').click();
	await newFolder(b, 'Switches');
	await expectTree(b, ['Switches']);
});

test('C sees the tree and the entry in its folder and can change neither', async () => {
	await expectTree(c, ['Switches']);
	for (const id of ['edit', 'item-folder'])
		await expect(c.getByTestId(id)).toHaveCount(0);
	await c.getByTestId('item-more').click();
	await expect(c.getByRole('menuitem')).toHaveText(['History']);
	await c.keyboard.press('Escape');
	await expect(c.getByRole('menu')).toHaveCount(0);

	// Of a vault and of a folder the menu offers only the selection.
	for (const open of [vaultButton(c), treeNode(c, 'Netzwerk')]) {
		await open.click();
		await expect(await vaultMenu(c, 'level.new')).toHaveCount(0);
		await expect(c.getByRole('menuitem')).toHaveText(['Select']);
		await c.keyboard.press('Escape');
		await expect(c.getByRole('menu')).toHaveCount(0);
	}
	// A picked entry cannot be put into a folder either.
	await c.getByTestId('list-more').click();
	await c.getByRole('menuitem', { name: 'Select' }).click();
	await list(c)
		.getByRole('listitem')
		.filter({ hasText: ITEM })
		.locator('label:has([data-testid=item-pick])')
		.click();
	await expect(c.getByTestId('bulk-count')).toContainText('1');
	await expect(c.getByTestId('bulk-folder')).toHaveCount(0);
});

test('after B lost access the vault key rotates; A and C keep the tree and the place of the entry', async () => {
	const stored = async () => {
		const { vaults } = (await (
			await a.request.get('/api/v1/sync')
		).json()) as {
			vaults: {
				orgId: string | null;
				data: boolean;
				keyVersion: number;
				keyStale: boolean;
				rotating: unknown;
				folders: string;
				foldersRevision: number;
			}[];
		};
		return vaults.find((v) => v.orgId === orgId && !v.data)!;
	};
	const before = await stored();
	expect(before.keyVersion).toBe(1);

	await begin(a);
	await vaultButton(a).click();
	await openShare(a);
	const guest = a.getByRole('dialog').locator('li', { hasText: GUEST });
	await guest.getByTestId('grant-remove').click();
	await expect(guest.getByRole('button', { name: 'Add' })).toBeVisible();
	await a.keyboard.press('Escape');
	// A's client rotates the stale key after its next sync.
	await begin(a);
	await expect
		.poll(
			async () => {
				const v = await stored();
				return v.keyVersion > 1 && !v.keyStale && v.rotating === null;
			},
			{ timeout: 90_000 }
		)
		.toBe(true);
	// The same tree, sealed anew under the new key.
	const after = await stored();
	expect(after.folders).not.toBe(before.folders);
	expect(after.foldersRevision).toBe(before.foldersRevision);

	for (const page of [a, c]) {
		await expectTree(page, ['Switches']);
	}

	await begin(b);
	await expect(vaultButton(b)).toHaveCount(0);
	await expect(folders(b)).toHaveCount(0);
	await expect(row(b, ITEM)).toHaveCount(0);
});
