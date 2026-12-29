import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import {
	deriveUserDataKey,
	initSync,
	lockAll,
	sealUserData,
	unlockAccount,
} from '@wirevault/core-wasm';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import { assertE2eDatabase, query } from './database';
import {
	ADMIN,
	GUEST,
	MASTER_PASSWORD,
	allMembersKey,
	backToVault,
	begin,
	createOrg,
	invite,
	join,
	link,
	newFolder,
	newItem,
	openFolders,
	privateVault,
	quietStart,
	reopen,
	row,
	save,
	share,
	shot,
	test,
	treeNode,
	vaultMenu,
} from './helpers';

// The personal folders of an older version, nested and used in a private and
// in an organisation's vault: the next unlock turns them into folders of the
// private vault and personal collections. The rows are sealed here as that
// version sealed them.
const ORG = 'Folder-Org-Marker';
const VAULT = 'Folder-Vault-Marker';
const OWN_ITEM = 'Folder-Own-Item';
const ORG_ITEM = 'Folder-Org-Item';
const PARENT = { id: uuidv7(), parentId: null, name: 'Netzwerk' };
const CHILD = { id: uuidv7(), parentId: PARENT.id, name: 'LAN' };
const EMPTY = { id: uuidv7(), parentId: null, name: 'Leer' };

initSync({
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed path in the repo
	module: readFileSync(
		new URL('../../../packages/core-wasm/pkg/core_bg.wasm', import.meta.url)
	),
});

const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

test.setTimeout(180_000);

test.beforeEach(() => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

/// Stores `folders` and the folder of each item (`placed`: item id to folder
/// id) for `email`, sealed with the account's data key.
async function insertOldFolders(
	email: string,
	folders: { id: string; parentId: string | null; name: string }[],
	placed: Record<string, string>
) {
	const [account] = await query<{
		userId: string;
		keyId: number;
		publicKey: Buffer;
		kdfSalt: Buffer;
		kdfParams: string | { m: number; t: number; p: number };
		envelope: string;
	}>(
		`SELECT k.userId, k.keyId, k.publicKey, w.kdfSalt, w.kdfParams,
			w.envelope
		FROM UserKeys k JOIN User u ON u.id = k.userId
		JOIN UserKeyWrap w ON w.userId = k.userId AND w.keyId = k.keyId
		WHERE u.email = ? AND w.type = 'password' AND w.state = 'active'`,
		[email]
	);
	const { userId, kdfParams } = account;
	const key = deriveUserDataKey(
		unlockAccount(
			userId,
			account.keyId,
			'password',
			MASTER_PASSWORD,
			{
				kdfSalt: account.kdfSalt,
				kdfParams:
					typeof kdfParams === 'string'
						? (JSON.parse(kdfParams) as {
								m: number;
								t: number;
								p: number;
							})
						: kdfParams,
				envelope: account.envelope,
			},
			account.publicKey
		)
	);
	for (const { id, parentId, name } of folders)
		await query(
			`INSERT INTO Folder (id, userId, parentId, name, updatedAt)
			VALUES (?, ?, ?, ?, NOW())`,
			[
				id,
				userId,
				parentId,
				sealUserData(key, 'folder', userId, id, name),
			]
		);
	for (const [itemId, folderId] of Object.entries(placed))
		await query(
			`INSERT INTO ItemUserMeta (userId, itemId, data, updatedAt)
			VALUES (?, ?, ?, NOW())`,
			[
				userId,
				itemId,
				sealUserData(key, 'item-meta', userId, itemId, {
					folderId,
					tags: ['alt'],
					favorite: true,
					lastUsedAt: null,
					collections: [],
				}),
			]
		);
	lockAll();
}

type Folder = { id: string; parentId: string | null; name: string };
/// What the unlocked app holds, opened.
const opened = (page: Page, ids: string[]) =>
	page.evaluate((itemIds) => {
		type Items = {
			vaults: { orgId: string | null; folders: Folder[] }[];
			folders: Folder[];
			metas: Map<string, object>;
			records: Map<string, { id: string; record: Folder }>;
			placeOf(id: string): string | null;
		};
		const host = document.querySelector('#app') as unknown as {
			__vue_app__: {
				config: {
					globalProperties: { $pinia: { _s: Map<string, Items> } };
				};
			};
		};
		const items =
			host.__vue_app__.config.globalProperties.$pinia._s.get('items')!;
		// A plain copy: the state is reactive.
		return JSON.parse(
			JSON.stringify({
				tree: items.vaults.find((v) => !v.orgId)!.folders,
				orgTree: items.vaults.find((v) => v.orgId)!.folders,
				old: items.folders,
				metas: itemIds.map((id) => items.metas.get(id)),
				places: itemIds.map((id) => items.placeOf(id)),
				collections: [...items.records.values()].map((r) => ({
					id: r.id,
					parentId: r.record.parentId ?? null,
					name: r.record.name,
				})),
			})
		) as {
			tree: Folder[];
			orgTree: Folder[];
			old: Folder[];
			metas: object[];
			places: (string | null)[];
			collections: Folder[];
		};
	}, ids);

const byId = (list: { id: string }[]) =>
	[...list].sort((a, b) => a.id.localeCompare(b.id));

/// The sync without what changes by itself.
const stored = async (page: Page) => {
	const { vaults, items, folders, metas, orgMetas } = (await (
		await page.request.get('/api/v1/sync')
	).json()) as Record<string, { deletedAt?: string | null }[]>;
	return { vaults, items, folders, metas, orgMetas };
};

test('old folders become vault folders and collections at the next unlock', async ({
	page,
}) => {
	const orgId = await createOrg(page, ORG);
	await backToVault(page);
	await newItem(page, 'note', OWN_ITEM);
	await save(page);
	const ownId = page.url().split('/').pop()!;
	await page.getByTestId(`vault-new-${orgId}`).click();
	await page.getByTestId('vault-name').fill(VAULT);
	await page.getByTestId('vault-submit').click();
	await page
		.getByTestId(`group-${orgId}`)
		.getByRole('button', { name: VAULT })
		.click();
	await newItem(page, 'note', ORG_ITEM);
	await save(page);
	const orgItemId = page.url().split('/').pop()!;
	expect(orgItemId).not.toBe(ownId);
	const ids = [ownId, orgItemId];

	await insertOldFolders(ADMIN, [PARENT, CHILD, EMPTY], {
		[ownId]: CHILD.id,
		[orgItemId]: CHILD.id,
	});
	await begin(page);
	await expect
		.poll(async () =>
			(await stored(page)).folders.every((f) => f.deletedAt)
		)
		.toBe(true);

	// Freshly unlocked, so read from what the server has.
	await reopen(page);
	const after = await stored(page);
	const meta = { folderId: null, tags: ['alt'], favorite: true };
	const check = async () => {
		const now = await opened(page, ids);
		expect(byId(now.tree)).toEqual(byId([PARENT, CHILD, EMPTY]));
		expect(now.orgTree).toEqual([]);
		expect(now.old).toEqual([]);
		expect(now.places).toEqual([CHILD.id, null]);
		expect(now.metas).toEqual([
			expect.objectContaining({ ...meta, collections: [] }),
			expect.objectContaining({ ...meta, collections: [CHILD.id] }),
		]);
		expect(byId(now.collections)).toEqual(byId([PARENT, CHILD]));
	};
	await check();

	// The collection holds the entry of the organisation's vault only.
	await page
		.getByTestId('collections-user')
		.locator('[data-part="branch-indicator"]')
		.click();
	await page
		.getByTestId('collections-user')
		.getByText(CHILD.name, { exact: true })
		.click();
	await expect(row(page, ORG_ITEM)).toBeVisible();
	await expect(row(page, OWN_ITEM)).toHaveCount(0);

	// One more unlock changes nothing.
	const writes: string[] = [];
	page.on('request', (r) => {
		if (
			r.method() !== 'GET' &&
			/\/api\/v1\/(items|vaults|folders)\b/.test(r.url())
		)
			writes.push(`${r.method()} ${r.url()}`);
	});
	await reopen(page);
	await link(page, 'All items').click();
	await expect(row(page, OWN_ITEM)).toBeVisible();
	await check();
	expect(await stored(page)).toEqual(after);
	expect(writes).toEqual([]);
});

// The errors of the page's console, with the address of a refused request.
// Not those of setting up an organisation: it asks for keys that are not
// there yet, or that another session made first.
function consoleErrors(page: Page) {
	const errors: string[] = [];
	page.on('console', (m) => {
		const { url } = m.location();
		if (
			m.type() === 'error' &&
			!/\/(keys\/me|provisioner|teams\/[^/]+\/keys)$/.test(url)
		)
			errors.push(`${m.text()} ${url}`);
	});
	page.on('pageerror', (e) => errors.push(e.message));
	return errors;
}
const location = (page: Page) => page.getByTestId('item-path');
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 360, height: 780 };
const LONG = `Ordner-${'x'.repeat(150)}`;
/// Nothing sticks out of the page to the right.
const fits = (page: Page) =>
	expect
		.poll(() =>
			page.evaluate(
				() =>
					document.documentElement.scrollWidth -
					document.documentElement.clientWidth
			)
		)
		.toBe(0);

test('folders of a vault through the page: create, fill, drag, rename, move, delete', async ({
	page,
}) => {
	const errors = consoleErrors(page);
	await createOrg(page, ORG);
	await backToVault(page);
	await newItem(page, 'note', OWN_ITEM);
	await save(page);

	await privateVault(page).click();
	await newFolder(page, 'Projekte');
	await treeNode(page, 'Projekte').click();
	await newFolder(page, 'Kunde');

	// A new entry goes into the open folder; its line names the way there.
	await treeNode(page, 'Kunde').click();
	await newItem(page, 'note', 'Angebot');
	await save(page);
	await expect(row(page, 'Angebot')).toBeVisible();
	await expect(location(page)).toContainText('PrivateProjekteKunde');

	// Dragged onto a folder of its own vault.
	await link(page, 'All items').click();
	await row(page, OWN_ITEM).dragTo(treeNode(page, 'Projekte'));
	await expect(treeNode(page, 'Projekte')).toContainText('2');
	// The folder shows what lies below it, too; the subfolder only its own.
	await treeNode(page, 'Projekte').click();
	await expect(row(page, OWN_ITEM)).toBeVisible();
	await expect(row(page, 'Angebot')).toBeVisible();
	await treeNode(page, 'Kunde').click();
	await expect(row(page, OWN_ITEM)).toHaveCount(0);

	await (await vaultMenu(page, 'level.rename')).click();
	await page.getByTestId('folder-name').fill('Kundin');
	// An icon of the set, chosen in a layer above the dialog.
	await page.getByTestId('folder-icon').click();
	await page.getByTestId('folder-icon-briefcase').click();
	await expect(page.getByTestId('folder-icon-remove')).toBeVisible();
	await page.getByTestId('folder-submit').click();
	await expect(treeNode(page, 'Kundin')).toBeVisible();
	const briefcase = treeNode(page, 'Kundin').locator('.lucide-briefcase');
	await expect(briefcase).toBeVisible();

	// Neither itself nor what lies below it is offered as the new place.
	await treeNode(page, 'Projekte').click();
	await (await vaultMenu(page, 'level.move')).click();
	await expect(
		page.getByTestId('folder-parent').locator('option')
	).toHaveCount(1);
	await page.getByTestId('folder-cancel').click();
	await privateVault(page).click();
	await newFolder(page, 'Archiv');
	await treeNode(page, 'Kundin').click();
	await (await vaultMenu(page, 'level.move')).click();
	await page.getByTestId('folder-parent').selectOption({ label: 'Archiv' });
	await page.getByTestId('folder-submit').click();
	await expect(page.getByRole('dialog')).toHaveCount(0);
	await row(page, 'Angebot').click();
	await expect(location(page)).toContainText('PrivateArchivKundin');

	// The same after an unlock, closed at first; without a mouse.
	await reopen(page);
	await expect(treeNode(page, 'Archiv')).toHaveCount(0);
	const chevron = page.getByTestId(/^vault-open-/);
	await expect(chevron).toHaveAttribute('aria-expanded', 'false');
	await chevron.press('Enter');
	await expect(chevron).toHaveAttribute('aria-expanded', 'true');
	const archive = page.getByRole('treeitem', { name: 'Archiv' }).first();
	await expect(archive).toHaveAttribute('aria-expanded', 'false');
	await page.keyboard.press('Tab');
	await expect(
		page.locator('[data-part=branch-control]:focus')
	).toContainText('Archiv');
	await page.keyboard.press('ArrowRight');
	await expect(archive).toHaveAttribute('aria-expanded', 'true');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await expect(row(page, 'Angebot')).toBeVisible();
	await expect(briefcase).toBeVisible();
	await expect(row(page, OWN_ITEM)).toHaveCount(0);

	// Deleting asks, names the subfolders and keeps the entries.
	await treeNode(page, 'Archiv').click();
	await (await vaultMenu(page, 'level.delete')).click();
	const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
	await expect(ask).toContainText('one subfolder');
	await ask.getByRole('button', { name: 'Delete' }).click();
	await expect(treeNode(page, 'Archiv')).toHaveCount(0);
	// The list falls back to the vault.
	await expect(privateVault(page)).toHaveAttribute('aria-pressed', 'true');
	await expect(row(page, 'Angebot')).toBeVisible();
	await expect(row(page, OWN_ITEM)).toBeVisible();
	expect(errors).toEqual([]);
});

test('nested collections, and what a reader sees of the folders of an organisation', async ({
	page,
	browser,
}) => {
	const errors = consoleErrors(page);
	const orgId = await createOrg(page, ORG);
	const context = await browser.newContext({ serviceWorkers: 'block' });
	const guest = await context.newPage();
	await join(guest, await invite(page, GUEST), GUEST);
	await allMembersKey(page, ORG);
	await allMembersKey(guest, ORG, page);
	await page.getByTestId(`vault-new-${orgId}`).click();
	await page.getByTestId('vault-name').fill(VAULT);
	await page.getByTestId('vault-submit').click();
	const orgVault = (p: Page) =>
		p
			.getByTestId(`group-${orgId}`)
			.locator('[data-testid^="vault-"][aria-pressed]');
	await orgVault(page).click();
	await share(page, GUEST, 'read');
	await newFolder(page, 'Server');
	await treeNode(page, 'Server').click();
	await newFolder(page, 'Berlin');
	await newFolder(page, LONG);
	await treeNode(page, 'Berlin').click();
	await newItem(page, 'login', ORG_ITEM);
	await save(page);

	// A collection below another, chosen in the assignment by its path.
	const user = page.getByTestId('collections-user');
	await page.getByTestId('collection-new-user').click();
	await page.getByTestId('collection-name').fill('Kunden');
	// A picture of one's own.
	const chooser = page.waitForEvent('filechooser');
	await page.getByTestId('collection-icon').click();
	await page.getByTestId('collection-icon-upload').click();
	await (
		await chooser
	).setFiles({ name: 'icon.png', mimeType: 'image/png', buffer: PIXEL });
	await expect(page.getByTestId('collection-icon-remove')).toBeVisible();
	await page.getByTestId('collection-submit').click();
	await expect(
		treeNode(page, 'Kunden').locator('img[src^="data:image/"]')
	).toBeVisible();
	await user.getByText('Kunden', { exact: true }).click();
	await (await vaultMenu(page, 'level.new')).click();
	await page.getByTestId('collection-name').fill('Nord');
	await page.getByTestId('collection-submit').click();
	await expect(user.getByText('Nord', { exact: true })).toBeVisible();
	await treeNode(page, 'Berlin').click();
	await row(page, ORG_ITEM).click();
	await page.getByTestId('item-more').click();
	await page.getByRole('menuitem', { name: 'Assign to collection' }).click();
	await page
		.getByTestId('item-collections')
		.getByRole('button', { name: 'Kunden / Nord' })
		.click();
	await page.keyboard.press('Escape');
	await user.getByText('Kunden', { exact: true }).click();
	await expect(row(page, ORG_ITEM)).toBeVisible();
	await shot(page, 'collection', { size: WIDE, locales: ['de', 'en'] });

	await treeNode(page, 'Berlin').click();
	await row(page, ORG_ITEM).click();
	await shot(page, 'tree-open-entry', { size: WIDE, locales: ['de', 'en'] });
	await treeNode(page, 'Server').click();
	await page.getByTestId('list-more').click();
	await expect(page.getByRole('menu')).toBeVisible();
	await shot(page, 'folder-menu', { size: WIDE, locales: ['de'] });
	await page.keyboard.press('Escape');
	await (await vaultMenu(page, 'level.move')).click();
	await expect(page.getByTestId('folder-parent')).toBeVisible();
	await shot(page, 'folder-move', { size: WIDE, locales: ['de'] });
	await page.getByTestId('folder-cancel').click();
	await (await vaultMenu(page, 'level.new')).click();
	await expect(page.getByTestId('folder-name')).toBeVisible();
	await shot(page, 'folder-new', { size: WIDE, locales: ['de'] });
	await shot(page, 'folder-new-360', { size: PHONE, locales: ['de'] });
	await page.getByTestId('folder-cancel').click();
	await (await vaultMenu(page, 'level.delete')).click();
	await expect(page.getByText('Delete this folder?')).toBeVisible();
	await shot(page, 'folder-delete', { size: WIDE });
	await page.getByRole('button', { name: 'Cancel' }).click();
	await page.getByTestId('collections-info').click();
	await shot(page, 'collections-info', { size: WIDE, locales: ['de'] });
	await page.keyboard.press('Escape');

	// At 360 px a long name stays inside the list, the entry and the drawer.
	await treeNode(page, LONG).click();
	await newItem(page, 'note', 'Tief');
	await save(page);
	await page.setViewportSize(PHONE);
	await expect(location(page)).toContainText('ServerOrdner-');
	await fits(page);
	// Every line of the wrapped path starts at the content's edge.
	const starts = await location(page)
		.getByRole('button')
		.evaluateAll((all) => all.map((b) => b.getBoundingClientRect().x));
	const icons = await location(page)
		.locator('svg')
		.evaluateAll((all) => all.map((i) => i.getBoundingClientRect().x));
	expect(Math.min(...icons)).toBeGreaterThan(Math.min(...starts));
	await shot(page, 'entry-360');
	await page.goBack();
	await expect(row(page, 'Tief')).toBeVisible();
	await fits(page);
	await shot(page, 'list-360');
	await page.getByRole('button', { name: 'Open navigation' }).click();
	const long = treeNode(page, LONG);
	await expect(long).toBeInViewport();
	// A level indents by 12 px (the drawer still slides in at first).
	const left = async (name: string) =>
		(await treeNode(page, name).boundingBox())!.x;
	await expect
		.poll(async () =>
			Math.round((await left(LONG)) - (await left('Server')))
		)
		.toBe(12);
	const box = (await long.boundingBox())!;
	expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
	await fits(page);
	await shot(page, 'drawer-360');
	expect(errors).toEqual([]);

	// Read access: the folders show, nothing of them can be changed.
	const guestErrors = consoleErrors(guest);
	await begin(guest);
	await shot(guest, 'tree-closed', { size: WIDE, locales: ['de'] });
	await orgVault(guest).click();
	await openFolders(guest);
	await treeNode(guest, 'Server').click();
	await expect(row(guest, ORG_ITEM)).toBeVisible();
	await expect(await vaultMenu(guest, 'level.new')).toHaveCount(0);
	await expect(guest.getByRole('menuitem')).toHaveCount(1);
	await guest.keyboard.press('Escape');
	await row(guest, ORG_ITEM).click();
	await expect(location(guest)).toContainText('ServerBerlin');
	await expect(guest.getByTestId('item-folder')).toHaveCount(0);
	// Beside the path, not cut off with it.
	const only = guest.getByTestId('vault-info').getByText('Read only');
	expect(await only.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
		true
	);
	await expect(only).toBeInViewport({ ratio: 1 });
	await shot(guest, 'reader', { size: WIDE, locales: ['de'] });
	expect(guestErrors).toEqual([]);
	await context.close();
});
