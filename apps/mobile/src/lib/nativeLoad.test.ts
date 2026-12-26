import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setCryptoBackend } from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { setTranslate } from '@wirevault/client/i18n';
import type { ItemJs } from '@wirevault/core-wasm';
import { createPinia, setActivePinia } from 'pinia';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { dispatch } from '../../modules/core/src';
import { createNativeBackend, decode } from './nativeCrypto';

// A large vault loading through the app's backend: the real items store
// over `createNativeBackend`, the module answered by core-wasm in process
// (as nativeParity.test.ts does), batches unpacked here. Only the server
// is a stand-in.

setTranslate((key) => key);

const api = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('@wirevault/client/lib/orgApi', () => ({}));
vi.mock('@wirevault/client/lib/rotationApi', () => ({}));
vi.mock('@wirevault/client/lib/authClient', () => ({ authClient: {} }));
const account = vi.hoisted(() => ({
	handle: 0,
	publicKey: new Uint8Array(),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({ ...account, keyId: 1, dataKeyWrap: null }),
		withProof: <T>(action: () => Promise<T>) => action(),
		sealed: [],
	}),
}));
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));

import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';

const wasm = createInProcessBackend(
	readFileSync(
		resolve(
			import.meta.dirname,
			'../../../../packages/core-wasm/pkg/core_bg.wasm'
		)
	)
);
const core = <T>(type: string, ...args: unknown[]) => wasm<T>({ type, args });

// The handles the module gave out and has not released yet.
const ISSUES = new Set(['deriveUserDataKey', 'unwrapVaultKey', 'openItemKey']);
const live = new Set<number>();
let issued = 0;
let dispatched = 0;
let onBatch = () => {};

type Request = { type: string; args: unknown[] };
async function wire({ type, args }: Request) {
	try {
		const value = await wasm({ type, args: decode(args) as unknown[] });
		if (ISSUES.has(type)) {
			live.add(value as number);
			issued++;
		}
		if (type === 'releaseKey') live.delete(args[0] as number);
		// The load's answers hold no bytes.
		return value === undefined ? {} : { result: value };
	} catch (error) {
		return { error: (error as Error).message };
	}
}

const N = 1000;
let sync: object;

beforeAll(async () => {
	account.handle = await core<number>('newSymmetricKey');
	account.publicKey = await core<Uint8Array<ArrayBuffer>>(
		'publicKeyOf',
		account.handle
	);
	const vk = await core<number>('newSymmetricKey');
	const item = await core<ItemJs>('newItem', 'login');
	const items = [];
	let first = '';
	for (let i = 0; i < N; i++) {
		const id = `i${i}`;
		const ik = await core<number>('newSymmetricKey');
		const sealed = await core<string>('sealItem', ik, id, 1, {
			...item,
			title: id,
		});
		first ||= sealed;
		items.push({
			id,
			vaultId: 'v1',
			itemKey: await core<string>('sealItemKey', vk, ik, 'v1', 1),
			itemKeyVersion: 1,
			vaultKeyVersion: 1,
			schemaVersion: 1,
			// One broken envelope: the blob of another item.
			data: i === 500 ? first : sealed,
			revision: 1,
			deletedAt: null,
			purgedAt: null,
			updatedAt: '2026-01-01T00:00:00Z',
		});
		await core('releaseKey', ik);
	}
	sync = {
		vaults: [
			{
				id: 'v1',
				name: await core<string>(
					'sealVaultName',
					vk,
					'v1',
					1,
					'Private'
				),
				keyVersion: 1,
				revision: 1,
				role: 'manage',
				grant: {
					envelope: await core<string>(
						'wrapVaultKey',
						vk,
						account.publicKey,
						'v1',
						1
					),
					keyVersion: 1,
				},
				orgId: null,
				via: 'user',
				keyStale: false,
				rotating: null,
			},
		],
		items,
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	};
	await core('releaseKey', vk);
	setCryptoBackend(createNativeBackend);
	vi.mocked(dispatch).mockImplementation(async (json) => {
		dispatched++;
		const request = JSON.parse(json) as Request;
		if (request.type !== 'batch')
			return JSON.stringify(await wire(request));
		onBatch();
		const answers = [];
		// In order, as the core thread answers them.
		for (const r of request.args[0] as Request[])
			answers.push(await wire(r));
		return JSON.stringify({ result: answers });
	});
}, 60_000);

beforeEach(() => {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	api.sync.mockResolvedValue(sync);
	dispatched = 0;
	onBatch = () => {};
});

test('a vault of 1000 items loads in a few batches', async () => {
	const items = useItemsStore();
	await items.load({ afterSync: false });
	expect(items.items.size).toBe(N - 1);
	expect([...items.unreadable.keys()]).toEqual(['i500']);
	expect(items.items.get('i999')?.item.title).toBe('i999');
	expect(dispatched).toBeLessThan(30);
});

test('a lock during the load keeps nothing and releases every handle', async () => {
	const items = useItemsStore();
	live.clear();
	issued = 0;
	onBatch = () => {
		onBatch = () => {};
		items.clear();
	};
	await items.load({ afterSync: false });
	expect(items.items.size).toBe(0);
	// The releases go out in the next batch.
	await vi.waitFor(() => expect(live.size).toBe(0));
	expect(issued).toBeGreaterThan(N);
});
