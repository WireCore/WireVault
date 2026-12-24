import { setKeyValueStore } from '@wirevault/client/lib/storage';
import { setPendingStore } from '@wirevault/client/lib/pendingQueue';
import { setTranslate } from '@wirevault/client/i18n';
import type { ItemJs } from '@wirevault/core-wasm';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Offline edits on the phone: the client's queue (packages/client) in the
// app's SQLite database (expo-sqlite over Node's SQLite, src/test-setup.ts).
// The server and the core are stand-ins; the queue, its store and the
// stores' flush and merge are the real ones. A "restart" is a new set of
// stores over the same database.

setTranslate((key) => key);

const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	sealItemKey: vi.fn(),
	sealItem: vi.fn(),
	mergeItems: vi.fn(),
	newItem: vi.fn(),
	releaseKey: vi.fn(),
	openUserData: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	createItem: vi.fn(),
	updateItem: vi.fn(),
	trashItem: vi.fn(),
	restoreItem: vi.fn(),
	purgeItem: vi.fn(),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('@wirevault/client/lib/orgApi', () => ({
	listKeyRequests: vi.fn(async () => []),
}));
vi.mock('@wirevault/client/lib/rotationApi', () => ({}));
vi.mock('@wirevault/client/lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({
			handle: 1,
			publicKey: new Uint8Array(32),
			keyId: 1,
			dataKeyWrap: null,
		}),
		withProof: <T>(action: () => Promise<T>) => action(),
		sealed: [],
	}),
}));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-crypto', () => ({ getRandomValues: vi.fn() }));
vi.mock('expo-constants', () => ({
	default: { expoConfig: { version: '0.1.0' } },
}));
vi.mock('./nativeCrypto', () => ({ createNativeBackend: vi.fn() }));

import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { compat, readOnlyAware } from './compat';
import { pendingOf } from './connection';
import { conflictName } from './editing';
import { keyValueStore } from './storage';

const account = { server: 'https://vault.example', userId: 'u1' };
const stored = async () => (await pendingOf(account).getValue()) ?? [];

const login = (title: string, password = ''): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [
		{
			id: 's',
			label: null,
			fields: [
				{
					id: 'password',
					type: 'concealed',
					role: null,
					label: null,
					value: password,
				},
			],
		},
	],
});
const itemDto = (id: string, extra: object = {}) => ({
	id,
	vaultId: 'v1',
	itemKey: `ik-${id}`,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: `data-${id}`,
	revision: 3,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	editedAt: '2026-01-01T00:00:00Z',
	...extra,
});
const sync = {
	vaults: [
		{
			id: 'v1',
			name: 'sealed-name',
			keyVersion: 1,
			revision: 1,
			role: 'manage',
			grant: { envelope: 'grant', keyVersion: 1 },
			orgId: null,
			via: 'user',
			keyStale: false,
			rotating: null,
		},
	],
	items: [itemDto('a')],
	folders: [],
	metas: [],
	orgMetas: [],
	orgs: [],
};
const offline = () => new TypeError('Network request failed');

// Sealed content is an opaque handle; only `openItem` gives the item back.
const sealed = new Map<string, ItemJs>();

/// A start of the app: new stores over the same database, unlocked.
async function start() {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	vi.spyOn(useOrgsStore(), 'afterSync').mockResolvedValue(undefined);
	const items = useItemsStore();
	await items.load();
	await items.flushPending();
	return items;
}

beforeEach(async () => {
	vi.resetAllMocks();
	setKeyValueStore(keyValueStore);
	setPendingStore(readOnlyAware(() => pendingOf(account)));
	compat.readOnly = false;
	await pendingOf(account).removeValue();
	sealed.clear();
	let handle = 100;
	crypto.deriveUserDataKey.mockResolvedValue(50);
	crypto.newSymmetricKey.mockImplementation(async () => ++handle);
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Privat');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.sealItem.mockImplementation(
		async (_k: number, _id: string, _v: number, item: ItemJs) => {
			const data = `wv1.xc20p.${sealed.size}`;
			sealed.set(data, item);
			return data;
		}
	);
	crypto.openItem.mockImplementation(
		async (_k: number, data: string) => sealed.get(data) ?? login('GitHub')
	);
	crypto.releaseKey.mockResolvedValue(undefined);
	api.sync.mockResolvedValue(sync);
});

/// The password edit of item `a`, made with the server unreachable.
async function editOffline(password: string) {
	const items = await start();
	api.updateItem.mockRejectedValue(offline());
	const now = items.items.get('a')!;
	await items.save({ ...now, item: login('GitHub', password) }, now.item);
	return items;
}

describe('offline edits', () => {
	it('wait in the database, survive a restart and go out once the server answers', async () => {
		const items = await editOffline('Neu-1');
		// Shown at once, waiting in SQLite.
		expect(items.items.get('a')?.item.title).toBe('GitHub');
		expect((await stored()).map((e) => [e.kind, e.itemId])).toEqual([
			['update', 'a'],
		]);

		// The app ends while offline; the next start is offline too.
		api.updateItem.mockRejectedValue(offline());
		const again = await start();
		expect(again.pending.map((e) => e.itemId)).toEqual(['a']);
		expect(again.items.get('a')?.item.sections[0].fields[0].value).toBe(
			'Neu-1'
		);
		expect(await stored()).toHaveLength(1);

		// The server answers: the edit goes out at its revision and the
		// queue is empty.
		api.updateItem.mockReset();
		api.updateItem.mockResolvedValue({ revision: 4 });
		await again.flushPending();
		expect(api.updateItem).toHaveBeenCalledWith('a', 3, {
			data: expect.stringMatching(/^wv1\.xc20p\./) as string,
			schemaVersion: 1,
		});
		const [, , body] = api.updateItem.mock.calls[0] as [
			string,
			number,
			{ data: string },
		];
		expect(sealed.get(body.data)?.sections[0].fields[0].value).toBe(
			'Neu-1'
		);
		expect(await stored()).toEqual([]);
		expect(again.pending).toEqual([]);
		expect(again.items.get('a')?.revision).toBe(4);
	});

	it('merge with a change made elsewhere and name the fields both changed', async () => {
		await editOffline('Neu-1');
		api.updateItem.mockRejectedValue(offline());
		const items = await start();
		// Meanwhile someone else changed the password too.
		sealed.set('theirs', login('GitHub', 'Anders-2'));
		api.updateItem.mockReset();
		api.updateItem
			.mockRejectedValueOnce(
				Object.assign(new Error('S-CF'), {
					code: 'S-CF',
					status: 409,
					body: {
						current: itemDto('a', { revision: 7, data: 'theirs' }),
					},
				})
			)
			.mockResolvedValueOnce({ revision: 8 });
		crypto.mergeItems.mockImplementation(
			async (_base: ItemJs, mine: ItemJs) => ({
				item: mine,
				conflicts: ['password'],
			})
		);
		await items.flushPending();

		// Mine kept, saved on top of theirs; theirs stays in the history.
		expect(api.updateItem).toHaveBeenLastCalledWith(
			'a',
			7,
			expect.anything()
		);
		expect(items.items.get('a')).toMatchObject({ revision: 8 });
		expect(items.items.get('a')?.item.sections[0].fields[0].value).toBe(
			'Neu-1'
		);
		expect(items.conflicts.get('a')).toEqual(['password']);
		expect(await stored()).toEqual([]);
		// M-Konflikt names the field as the item view does.
		expect(
			items.conflicts.get('a')!.map((id) =>
				conflictName(items.items.get('a')!.item, id, {
					title: 'Titel',
					type: 'Typ',
					fieldLabel: (f) =>
						f.id === 'password' ? 'Passwort' : f.id,
					sectionLabel: () => '',
				})
			)
		).toEqual(['Passwort']);
	});

	it('neither go out nor show while the app only reads (M-Update), and no new one waits', async () => {
		await editOffline('Neu-1');
		compat.readOnly = true;
		api.updateItem.mockReset();
		api.updateItem.mockResolvedValue({ revision: 4 });
		const items = await start();
		await items.flushPending();
		expect(api.updateItem).not.toHaveBeenCalled();
		expect(items.pending).toEqual([]);
		// Still there for after the update.
		expect(await stored()).toHaveLength(1);

		api.updateItem.mockRejectedValue(offline());
		const now = items.items.get('a')!;
		await expect(
			items.save({ ...now, item: login('GitHub', 'X') }, now.item)
		).rejects.toThrow('READ_ONLY');
		expect(await stored()).toHaveLength(1);
	});
});
