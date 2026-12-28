import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient } from '@wirevault/client';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { noAuth } from '@wirevault/client/lib/noAuth';
import { toB64 } from '@wirevault/client/lib/vaultApi';
import type { AccountSetupJs, ItemJs, WrapJs } from '@wirevault/core-wasm';
import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';

// Unlocking without the server, from the app's offline copy: the stores, the
// copy, its database and the core (core-wasm in process) are the real ones,
// only the server is a stand-in.

vi.mock('react-native', () => ({
	AppState: { currentState: 'background', addEventListener: vi.fn() },
}));
vi.mock('expo-constants', () => ({
	default: { expoConfig: { version: '0.1.0' } },
}));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-crypto', () => ({ getRandomValues: vi.fn() }));
vi.mock('./nativeCrypto', () => ({ createNativeBackend: vi.fn() }));

import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { connection } from './connection';
import { offline, offlineFetch } from './offline';
import { keyValueStore, localStorageShim } from './storage';
import { vaultLists } from './vaultData';
import { inScope, scopeChoices } from './vaultList';

const wasm = createInProcessBackend(
	readFileSync(
		resolve(
			import.meta.dirname,
			'../../../../packages/core-wasm/pkg/core_bg.wasm'
		)
	)
);
const core = <T>(type: string, ...args: unknown[]) => wasm<T>({ type, args });

const PASSWORD = 'Master-Pw#8kT3rNw5Yb1';
const FOLDER = '00000000-0000-7000-8000-00000000000a';
const BELOW = '00000000-0000-7000-8000-00000000000b';
const COLLECTION = '00000000-0000-7000-8000-00000000000c';

/// The server's answers: one login in a nested folder of the private vault
/// and in a collection of the own data vault.
async function answers() {
	const setup = await core<AccountSetupJs>('setupAccount', 'u1', 1, PASSWORD);
	const wire = (w: WrapJs) => ({ ...w, kdfSalt: toB64(w.kdfSalt) });
	const account = await core<number>(
		'unlockAccount',
		'u1',
		1,
		'password',
		PASSWORD,
		setup.password,
		setup.publicKey
	);
	const dataKey = await core<number>('deriveUserDataKey', account);
	const vault = async (id: string, extra: object) => {
		const key = await core<number>('newSymmetricKey');
		return {
			key,
			dto: {
				id,
				name: await core('sealVaultName', key, id, 1, 'Privat'),
				keyVersion: 1,
				revision: 1,
				role: 'manage',
				grant: {
					envelope: await core(
						'wrapVaultKey',
						key,
						setup.publicKey,
						id,
						1
					),
					keyVersion: 1,
				},
				orgId: null,
				via: 'user',
				keyStale: false,
				rotating: null,
				...extra,
			},
		};
	};
	const tree = {
		folders: [
			{ id: FOLDER, parentId: null, name: 'Netzwerk' },
			{ id: BELOW, parentId: FOLDER, name: 'Router' },
		],
	};
	const own = await vault('v1', {});
	const data = await vault('d1', { data: true });
	const itemKey = await core<number>('newSymmetricKey');
	const item = async (
		id: string,
		vaultId: string,
		vaultKey: number,
		sealed: string
	) => ({
		id,
		vaultId,
		itemKey: await core('sealItemKey', vaultKey, itemKey, vaultId, 1),
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: sealed,
		revision: 1,
		deletedAt: null,
		purgedAt: null,
		updatedAt: '2026-01-01T00:00:00Z',
	});
	const login = await core<ItemJs>('newItem', 'login');
	return {
		'/api/v1/keys/me': {
			keyId: 1,
			publicKey: toB64(setup.publicKey),
			wraps: [{ ...wire(setup.password), type: 'password' }],
		},
		'/api/v1/keys/me/proof/challenge': {
			id: 'p1',
			serverPublicKey: toB64(setup.publicKey),
			nonce: toB64(new Uint8Array(32)),
		},
		'/api/v1/keys/me/proof': {},
		'/api/v1/sync': {
			vaults: [
				{
					...own.dto,
					folders: await core(
						'sealVaultFolders',
						own.key,
						'v1',
						1,
						tree
					),
					foldersRevision: 1,
				},
				data.dto,
			],
			items: [
				await item(
					'i1',
					'v1',
					own.key,
					await core('sealItem', itemKey, 'i1', 1, {
						...login,
						title: 'Fritzbox',
					})
				),
				await item(
					COLLECTION,
					'd1',
					data.key,
					await core('sealDataRecord', itemKey, COLLECTION, 1, {
						kind: 'collection',
						name: 'Kunden',
					})
				),
			],
			folders: [],
			metas: [
				{
					itemId: 'i1',
					revision: 1,
					data: await core(
						'sealUserData',
						dataKey,
						'item-meta',
						'u1',
						'i1',
						{
							folderId: null,
							tags: [],
							favorite: false,
							lastUsedAt: null,
							collections: [COLLECTION],
						}
					),
				},
			],
			orgMetas: [
				{
					itemId: 'i1',
					revision: 1,
					itemKeyVersion: 1,
					data: await core('sealItemOrgMeta', itemKey, 'i1', 1, {
						collections: [],
						folderId: BELOW,
					}),
				},
			],
			orgs: [],
		},
	};
}

/// The app started and unlocked: new stores over the same database.
async function unlock() {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	await useVaultStore().unlock(PASSWORD);
	await useItemsStore().load({ afterSync: false });
}

test('folders, places and collections are there after unlocking offline', async () => {
	globalThis.localStorage = localStorageShim as unknown as Storage;
	connection.server = 'https://vault.example';
	connection.userId = 'u1';
	createClient({
		baseUrl: connection.server,
		auth: { kind: 'bearer', token: () => 'token' },
		onUnauthenticated: () => {},
		authClient: noAuth,
		translate: (key) => key,
		createCryptoBackend: () => wasm,
		fetch: offlineFetch,
		offlineUnlock: true,
		autoLock: false,
		keyValueStore,
		appState: { onActivity: () => () => {}, onState: () => () => {} },
	});
	const server = new Map<string, unknown>(Object.entries(await answers()));
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL) => {
			const body = server.get(new URL(input).pathname);
			return Response.json(body ?? {}, { status: body ? 200 : 404 });
		})
	);
	await unlock();
	expect(offline.on).toBe(false);
	expect(useItemsStore().items.size).toBe(1);

	vi.stubGlobal(
		'fetch',
		vi.fn().mockRejectedValue(new TypeError('no network'))
	);
	await unlock();
	expect(offline.on).toBe(true);
	expect(useItemsStore().placeOf('i1')).toBe(BELOW);
	const lists = vaultLists();
	const choices = scopeChoices(lists);
	expect(choices.vaults.map((c) => [c.path, c.count])).toEqual([
		['Privat', 1],
		['Privat / Netzwerk', 1],
		['Privat / Netzwerk / Router', 1],
	]);
	expect(choices.collections[0].rows.map((c) => [c.path, c.count])).toEqual([
		['Kunden', 1],
	]);
	for (const scope of [
		{ kind: 'folder', vaultId: 'v1', id: FOLDER },
		{ kind: 'collection', id: COLLECTION },
	] as const)
		expect(inScope(lists, scope).map((e) => e.item.title)).toEqual([
			'Fritzbox',
		]);
	vi.unstubAllGlobals();
}, 60_000);
