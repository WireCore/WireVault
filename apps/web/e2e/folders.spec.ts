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
	MASTER_PASSWORD,
	backToVault,
	begin,
	createOrg,
	link,
	newItem,
	quietStart,
	reopen,
	row,
	save,
	test,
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

test.setTimeout(180_000);

test.beforeAll(() => {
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
		.getByRole('button', { name: CHILD.name })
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
