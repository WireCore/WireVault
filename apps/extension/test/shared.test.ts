import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPinia, setActivePinia } from 'pinia';
import { beforeAll, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { initSync, type ItemJs } from '@wirevault/core-wasm';
import {
	cryptoApi,
	setCryptoBackend,
} from '@wirevault/client/crypto/cryptoApi';
import { createInProcessBackend } from '@wirevault/client/crypto/inProcess';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useSessionStore } from '@wirevault/client/stores/session';
import { answerFrame } from '../utils/autofill';

// An item shared with the user through an item grant reaches the autofill
// like any other: the real core opens the grant (from the sharer's key, as
// the people list names it) and the item, and the frame's sign-in form is
// offered it under the same field rules.

const api = vi.hoisted(() => ({ sync: vi.fn(), people: vi.fn() }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('@wirevault/client/lib/orgApi', () => ({
	listKeyRequests: async () => [],
	listMembers: async () => [],
}));
const account = vi.hoisted(() => ({ handle: 0, publicKey: new Uint8Array() }));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({ ...account, keyId: 1, dataKeyWrap: null }),
		withProof: <T>(action: () => Promise<T>) => action(),
		sealed: [],
		accountRotating: false,
	}),
}));
vi.mock('../utils/vault', async () => {
	const { extras } = await import('../utils/extras');
	return {
		opened: async () => true,
		urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
			extras.urlMatches(...args),
		isHttpDowngrade: async (value: string, page: string) =>
			extras.isHttpDowngrade(value, page),
	};
});

beforeAll(() => {
	const wasm = readFileSync(
		fileURLToPath(import.meta.resolve('@wirevault/core-wasm/core_bg.wasm'))
	);
	initSync({ module: wasm });
	setCryptoBackend(() => createInProcessBackend(wasm));
});

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const login = (title: string, url: string): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				{
					id: 'username',
					type: 'text',
					role: 'username',
					label: null,
					value: 'ann',
				},
				{
					id: 'password',
					type: 'concealed',
					role: 'password',
					label: null,
					value: 'Secret-1',
				},
				{ id: 'url', type: 'url', role: null, label: null, value: url },
			],
		},
	],
});
const sender = {
	url: 'https://bank.example/login',
	origin: 'https://bank.example',
	frameId: 0,
	tab: { id: 7, url: 'https://bank.example/login' },
} as unknown as Browser.runtime.MessageSender;

test('an item shared with me is offered to the matching sign-in form; one wrapped from another key than the listed sharer is not', async () => {
	fakeBrowser.reset();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'u1@x' };
	const me = await cryptoApi.newKeyPair();
	Object.assign(account, me);
	const sharer = await cryptoApi.newKeyPair();
	const forger = await cryptoApi.newKeyPair();
	const shared = async (id: string, from: number, url: string) => {
		const itemKey = await cryptoApi.newSymmetricKey();
		return {
			id,
			vaultId: 'v-owner',
			itemKey: null,
			itemKeyVersion: 1,
			vaultKeyVersion: 1,
			schemaVersion: 1,
			data: await cryptoApi.sealItem(itemKey, id, 1, login(id, url)),
			revision: 1,
			deletedAt: null,
			purgedAt: null,
			updatedAt: '2026-12-15T00:00:00Z',
			editedAt: '2026-12-15T00:00:00Z',
			orgId: null,
			role: 'read',
			grants: [
				{
					id: `g-${id}`,
					granteeType: 'user',
					granteeId: 'u1',
					granteeKeyId: 1,
					role: 'read',
					keyVersion: 1,
					envelope: await cryptoApi.wrapItemGrant(
						itemKey,
						from,
						me.publicKey,
						id,
						1
					),
					senderType: 'user',
					senderKeyId: 1,
					createdBy: 'u2',
				},
			],
		};
	};
	api.people.mockResolvedValue([
		{
			userId: 'u2',
			name: 'Bob',
			email: 'bob@x',
			key: { keyId: 1, publicKey: b64(sharer.publicKey) },
		},
	]);
	api.sync.mockResolvedValue({
		// The own private vault, whose grant does not open here: no items.
		vaults: [
			{
				id: 'v-own',
				name: 'wv1.xc20p.AAAA.BBBB',
				keyVersion: 1,
				revision: 1,
				role: 'manage',
				grant: { envelope: 'wv1.x25519-xc20p.A.B.C', keyVersion: 1 },
				travelSafe: false,
				approvalRequired: false,
				orgId: null,
				via: 'user',
				teamId: null,
				keyStale: false,
				exposedAt: null,
				rotating: null,
				data: false,
			},
		],
		items: [],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
		shared: [
			await shared('bank', sharer.handle, 'https://bank.example'),
			await shared('forged', forger.handle, 'https://bank.example'),
			await shared('other', sharer.handle, 'https://other.example'),
		],
	});
	await useItemsStore().load({ afterSync: false });
	expect([...useItemsStore().shared.keys()].sort()).toEqual([
		'bank',
		'other',
	]);

	const answer = await answerFrame(sender, false);
	expect(answer).toMatchObject({
		state: 'unlocked',
		candidates: [{ id: 'bank', title: 'bank', user: 'ann' }],
	});
});
