import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { setTranslate } from '../i18n';

setTranslate((key) => key);

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const OWN_PK = new Uint8Array(32).fill(1);
const GRANTEE_PK = new Uint8Array(32).fill(2);
const OWNER_PK = new Uint8Array(32).fill(3);
const crypto = vi.hoisted(() => ({
	wrapEmergencyVaultKey: vi.fn(),
	unwrapEmergencyVaultKey: vi.fn(),
	wrapEmergencyAccountKey: vi.fn(),
	unwrapEmergencyAccountKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	rewrapPassword: vi.fn(),
	openSealedAccount: vi.fn(),
	proveKeyPossession: vi.fn(),
	openUserData: vi.fn(),
	sealUserData: vi.fn(),
	openAttachmentMeta: vi.fn(),
	releaseKey: vi.fn(),
}));
const api = vi.hoisted(() => ({
	getEmergency: vi.fn(),
	invite: vi.fn(),
	step: vi.fn(),
	end: vi.fn(),
	putWraps: vi.fn(),
	putPin: vi.fn(),
	takeoverChallenge: vi.fn(),
	takeover: vi.fn(),
}));
const vaultApi = vi.hoisted(() => ({ sync: vi.fn() }));
const orgApi = vi.hoisted(() => ({ listMembers: vi.fn() }));
const items = vi.hoisted(() => ({
	openVaultKeys: vi.fn(),
	userDataKey: vi.fn(),
}));
const download = vi.hoisted(() => ({ downloadOpened: vi.fn() }));
vi.mock('../lib/attachmentDownload', () => download);
const orgs = vi.hoisted(() => ({ orgs: [] as object[] }));
const vault = vi.hoisted(() => ({
	assertStrong: vi.fn(),
	withProof: <T>(action: () => Promise<T>) => action(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/emergencyApi', () => api);
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('./items', async (original) => ({
	...(await original<object>()),
	useItemsStore: () => items,
}));
vi.mock('./orgs', () => ({ useOrgsStore: () => orgs }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		...vault,
		unlockedKeys: () => ({ handle: 1, publicKey: OWN_PK, keyId: 5 }),
	}),
}));

import { useEmergencyStore } from './emergency';
import { useSessionStore } from './session';

const base = {
	waitDays: 3,
	createdAt: '2026-12-01T00:00:00Z',
	acceptedAt: null,
	readyAt: null,
	requestedAt: null,
	waitEndsAt: null,
	rejectedAt: null,
	grantedAt: null,
	revokedAt: null,
};
const owned = (over: object) => ({
	...base,
	id: 'c1',
	kind: 'view',
	state: 'accepted',
	email: 'bo@x.y',
	grantee: {
		userId: 'u2',
		name: 'Bo',
		email: 'bo@x.y',
		key: { keyId: 4, publicKey: b64(GRANTEE_PK) },
	},
	// Confirmed: the pin opens to the listed key.
	ownerPin: 'pin',
	stale: false,
	...over,
});
const trusted = (over: object) => ({
	...base,
	id: 'c1',
	kind: 'view',
	state: 'granted',
	owner: {
		userId: 'owner',
		name: 'Ann',
		email: 'ann@x.y',
		key: { keyId: 3, publicKey: b64(OWNER_PK) },
	},
	account: null,
	...over,
});
const vaultDto = (id: string, over: object = {}) => ({
	id,
	name: `sealed-${id}`,
	keyVersion: 1,
	revision: 1,
	role: 'manage',
	grant: { envelope: `grant-${id}`, keyVersion: 1 },
	orgId: null,
	via: 'user',
	teamId: null,
	emergency: null,
	keyStale: false,
	exposedAt: null,
	rotating: null,
	data: false,
	...over,
});
const itemDto = (id: string, vaultId: string) => ({
	id,
	vaultId,
	itemKey: `ik-${id}`,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: `data-${id}`,
	revision: 1,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-12-01T00:00:00Z',
});
const syncOf = (vaults: object[], list: object[] = []) => ({
	vaults,
	items: list,
	folders: [],
	metas: [],
	orgMetas: [],
	orgs: [],
});
const state = (contacts: object[], list: object[] = []) => ({
	contacts,
	trusted: list,
});

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	orgs.orgs = [];
	let next = 100;
	items.openVaultKeys.mockImplementation(
		async (v: { keyVersion: number }) => ({
			key: {
				handle: ++next,
				version: v.keyVersion,
				orgId: null,
				teamId: null,
			},
			linked: false,
		})
	);
	crypto.wrapEmergencyVaultKey.mockImplementation(
		async (_k: number, _o: number, _t: Uint8Array, c: string, v: string) =>
			`wv1.x25519a-xc20p.${c}.${v}`
	);
	crypto.wrapEmergencyAccountKey.mockResolvedValue('wv1.x25519a-xc20p.acc');
	crypto.releaseKey.mockResolvedValue(undefined);
	crypto.openVaultName.mockResolvedValue('Their vault');
	crypto.openItemKey.mockImplementation(async () => ++next);
	crypto.openItem.mockImplementation(async (_k: number, data: string) => ({
		type: 'login',
		title: data,
		sections: [],
	}));
	api.putWraps.mockResolvedValue(undefined);
	api.putPin.mockResolvedValue(undefined);
	items.userDataKey.mockReturnValue(50);
	// `pin` opens to the listed key, `other` to another one; others not.
	crypto.openUserData.mockImplementation(
		async (
			_k: number,
			_kind: string,
			_u: string,
			_id: string,
			e: string
		) => {
			if (e === 'pin') return { keyId: 4, publicKey: b64(GRANTEE_PK) };
			if (e === 'other') return { keyId: 4, publicKey: b64(OWN_PK) };
			throw new Error('DECRYPT_FAILED');
		}
	);
});

// Owner

test('an accepted view contact gets a wrap of every own private vault key (no data, org or emergency vault), from the own account key to the listed key', async () => {
	api.getEmergency.mockResolvedValue(state([owned({})]));
	vaultApi.sync.mockResolvedValue(
		syncOf([
			vaultDto('v1'),
			vaultDto('v2', { keyVersion: 2 }),
			vaultDto('data', { data: true }),
			vaultDto('org', { via: 'member', orgId: 'o1' }),
			vaultDto('other', {
				via: 'emergency',
				role: 'read',
				emergency: { contactId: 'cx', ownerName: 'X' },
			}),
		])
	);
	const store = useEmergencyStore();
	await store.refresh();
	expect(
		items.openVaultKeys.mock.calls.map(([v]) => (v as { id: string }).id)
	).toEqual(['v1', 'v2']);
	expect(crypto.wrapEmergencyVaultKey).toHaveBeenCalledWith(
		101,
		1,
		GRANTEE_PK,
		'c1',
		'v1',
		1
	);
	expect(crypto.wrapEmergencyVaultKey).toHaveBeenCalledWith(
		102,
		1,
		GRANTEE_PK,
		'c1',
		'v2',
		2
	);
	expect(api.putWraps).toHaveBeenCalledWith('c1', {
		granteeKeyId: 4,
		vaults: [
			{
				vaultId: 'v1',
				keyVersion: 1,
				envelope: 'wv1.x25519a-xc20p.c1.v1',
			},
			{
				vaultId: 'v2',
				keyVersion: 2,
				envelope: 'wv1.x25519a-xc20p.c1.v2',
			},
		],
	});
	expect(crypto.releaseKey).toHaveBeenCalledWith(101);
	expect(crypto.releaseKey).toHaveBeenCalledWith(102);
	// Read again, so that `stale` and the state show the upload.
	expect(api.getEmergency).toHaveBeenCalledTimes(2);
	expect(store.wrapError).toBeNull();
});

test('a stale takeover contact (a key changed) gets the account key again; a contact that is not due gets nothing', async () => {
	api.getEmergency.mockResolvedValue(
		state([
			owned({ id: 'c1', kind: 'takeover', state: 'ready', stale: true }),
			owned({ id: 'c2', state: 'ready', stale: false }),
			owned({ id: 'c3', state: 'invited', grantee: null }),
			owned({ id: 'c4', state: 'revoked', stale: true }),
		])
	);
	await useEmergencyStore().refresh();
	expect(crypto.wrapEmergencyAccountKey).toHaveBeenCalledWith(
		1,
		GRANTEE_PK,
		'c1',
		5
	);
	expect(api.putWraps).toHaveBeenCalledOnce();
	expect(api.putWraps).toHaveBeenCalledWith('c1', {
		granteeKeyId: 4,
		account: { envelope: 'wv1.x25519a-xc20p.acc' },
	});
	// Nothing to open or to wrap from a vault.
	expect(vaultApi.sync).not.toHaveBeenCalled();
});

test('nothing is due: no sync, no upload', async () => {
	api.getEmergency.mockResolvedValue(
		state([owned({ state: 'granted', stale: false })])
	);
	await useEmergencyStore().refresh();
	expect(vaultApi.sync).not.toHaveBeenCalled();
	expect(api.putWraps).not.toHaveBeenCalled();
	expect(api.getEmergency).toHaveBeenCalledOnce();
});

test('a private vault that does not open at its current version stops the view upload, not the others; the error is kept', async () => {
	api.getEmergency.mockResolvedValue(
		state([
			owned({ id: 'c1', stale: true, state: 'ready' }),
			owned({ id: 'c2', kind: 'takeover' }),
		])
	);
	vaultApi.sync.mockResolvedValue(
		syncOf([vaultDto('v1'), vaultDto('v2', { keyVersion: 3 })])
	);
	// v2 rotates and its new key is not linked: only the old version opens.
	items.openVaultKeys.mockImplementation(
		async (v: { id: string; keyVersion: number }) => ({
			key: { handle: v.id === 'v1' ? 101 : 102, version: 1 },
			linked: false,
		})
	);
	const store = useEmergencyStore();
	await store.refresh();
	expect(api.putWraps).toHaveBeenCalledOnce();
	expect(api.putWraps.mock.calls[0][0]).toBe('c2');
	expect((store.wrapError as Error).message).toBe('EMERGENCY_VAULT_LOCKED');
	expect(crypto.releaseKey).toHaveBeenCalledWith(101);
	expect(crypto.releaseKey).toHaveBeenCalledWith(102);
});

// Trusted person

test('granted view access opens each vault only with the listed owner key of its own contact, read only and apart from the own vaults', async () => {
	api.getEmergency.mockResolvedValue(
		state(
			[],
			[
				trusted({}),
				// Asked, not granted: its vault is never opened.
				trusted({ id: 'c2', state: 'requested' }),
			]
		)
	);
	const emergencyVault = (id: string, contactId: string) =>
		vaultDto(id, {
			role: 'read',
			via: 'emergency',
			emergency: { contactId, ownerName: 'Ann' },
		});
	vaultApi.sync.mockResolvedValue(
		syncOf(
			[
				vaultDto('own'),
				emergencyVault('e1', 'c1'),
				emergencyVault('e2', 'c2'),
			],
			[itemDto('i1', 'e1'), itemDto('i2', 'e2'), itemDto('i3', 'own')]
		)
	);
	crypto.unwrapEmergencyVaultKey.mockResolvedValue(90);
	const store = useEmergencyStore();
	await store.refresh();
	expect(crypto.unwrapEmergencyVaultKey).toHaveBeenCalledOnce();
	expect(crypto.unwrapEmergencyVaultKey).toHaveBeenCalledWith(
		1,
		'grant-e1',
		OWNER_PK,
		'c1',
		'e1',
		1
	);
	expect(store.vaults).toEqual([
		{ id: 'e1', name: 'Their vault', contactId: 'c1', ownerName: 'Ann' },
	]);
	expect([...store.items.keys()]).toEqual(['i1']);
	expect(store.items.get('i1')?.item.title).toBe('data-i1');
	// Read only: no key stays open.
	expect(crypto.releaseKey).toHaveBeenCalledWith(90);
	// Nothing of the owner's is uploaded from here.
	expect(api.putWraps).not.toHaveBeenCalled();

	store.clear();
	expect(store.vaults).toEqual([]);
	expect(store.items.size).toBe(0);
});

test('a vault grant that does not open with the owner key (another sender) is not shown', async () => {
	api.getEmergency.mockResolvedValue(state([], [trusted({})]));
	vaultApi.sync.mockResolvedValue(
		syncOf(
			[
				vaultDto('e1', {
					via: 'emergency',
					emergency: { contactId: 'c1', ownerName: 'Ann' },
				}),
			],
			[itemDto('i1', 'e1')]
		)
	);
	crypto.unwrapEmergencyVaultKey.mockRejectedValue(
		new Error('DECRYPT_FAILED')
	);
	const store = useEmergencyStore();
	await store.refresh();
	expect(store.vaults).toEqual([]);
	expect(store.items.size).toBe(0);
	expect(crypto.openItemKey).not.toHaveBeenCalled();
});

const granted = () =>
	trusted({
		kind: 'takeover',
		account: { keyId: 3, envelope: 'wv1.x25519a-xc20p.acc' },
	});
const NEW_WRAP = {
	kdfSalt: new Uint8Array([1]),
	kdfParams: { m: 19456, t: 2, p: 1 },
	envelope: 'wv1.xc20p.new',
};

test('a takeover opens the wrap with the listed owner key, checks the new password wrap locally, then answers the bound challenge with the owner key', async () => {
	api.getEmergency.mockResolvedValue(state([], [granted()]));
	crypto.unwrapEmergencyAccountKey.mockResolvedValue(80);
	crypto.rewrapPassword.mockResolvedValue(NEW_WRAP);
	crypto.openSealedAccount.mockResolvedValue(81);
	api.takeoverChallenge.mockResolvedValue({
		id: 'ch',
		serverPublicKey: new Uint8Array(32),
		nonce: new Uint8Array(24),
	});
	crypto.proveKeyPossession.mockResolvedValue(new Uint8Array([7]));
	await useEmergencyStore().takeover('c1', 'New-Pw!x7Qz9Lm2Xv');

	expect(vault.assertStrong).toHaveBeenCalledWith(
		'New-Pw!x7Qz9Lm2Xv',
		expect.objectContaining({ email: 'ann@x.y', name: 'Ann' })
	);
	expect(crypto.unwrapEmergencyAccountKey).toHaveBeenCalledWith(
		1,
		'wv1.x25519a-xc20p.acc',
		OWNER_PK,
		'c1',
		3
	);
	expect(crypto.rewrapPassword).toHaveBeenCalledWith(
		80,
		'owner',
		3,
		'New-Pw!x7Qz9Lm2Xv'
	);
	expect(crypto.openSealedAccount).toHaveBeenCalledWith(
		'owner',
		3,
		'password',
		'New-Pw!x7Qz9Lm2Xv',
		NEW_WRAP,
		OWNER_PK
	);
	expect(crypto.proveKeyPossession).toHaveBeenCalledWith(
		80,
		new Uint8Array(32),
		new Uint8Array(24)
	);
	expect(api.takeover).toHaveBeenCalledWith('c1', {
		challengeId: 'ch',
		tag: new Uint8Array([7]),
		password: NEW_WRAP,
	});
	// The check came before anything was sent.
	expect(crypto.openSealedAccount.mock.invocationCallOrder[0]).toBeLessThan(
		api.takeoverChallenge.mock.invocationCallOrder[0]
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(80);
	expect(crypto.releaseKey).toHaveBeenCalledWith(81);
});

test('a new password wrap that does not open to the owner key is never sent', async () => {
	api.getEmergency.mockResolvedValue(state([], [granted()]));
	crypto.unwrapEmergencyAccountKey.mockResolvedValue(80);
	crypto.rewrapPassword.mockResolvedValue({
		...NEW_WRAP,
		envelope: 'wv1.xc20p.corrupted',
	});
	crypto.openSealedAccount.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await expect(
		useEmergencyStore().takeover('c1', 'New-Pw!x7Qz9Lm2Xv')
	).rejects.toThrow('TAKEOVER_VERIFY');
	expect(api.takeoverChallenge).not.toHaveBeenCalled();
	expect(api.takeover).not.toHaveBeenCalled();
	expect(crypto.releaseKey).toHaveBeenCalledWith(80);
});

test('a takeover wrap of another key than the listed owner key, or a contact not granted, is refused before anything opens', async () => {
	api.getEmergency.mockResolvedValue(
		state(
			[],
			[
				trusted({
					kind: 'takeover',
					account: { keyId: 2, envelope: 'wv1.x25519a-xc20p.old' },
				}),
				trusted({ id: 'c2', kind: 'takeover', state: 'requested' }),
			]
		)
	);
	const store = useEmergencyStore();
	await expect(store.takeover('c1', 'pw')).rejects.toThrow('KEY_MISMATCH');
	await expect(store.takeover('c2', 'pw')).rejects.toThrow('EM-STATE');
	expect(crypto.unwrapEmergencyAccountKey).not.toHaveBeenCalled();
	expect(api.takeover).not.toHaveBeenCalled();
});

test('a weak new password stops the takeover before the wrap opens', async () => {
	api.getEmergency.mockResolvedValue(state([], [granted()]));
	vault.assertStrong.mockRejectedValue(new Error('WEAK_PASSWORD'));
	await expect(useEmergencyStore().takeover('c1', 'short')).rejects.toThrow(
		'WEAK_PASSWORD'
	);
	expect(crypto.unwrapEmergencyAccountKey).not.toHaveBeenCalled();
});

test('orgs whose org key no other manager holds are named for the takeover warning; an org that cannot be checked is named apart', async () => {
	orgs.orgs = [
		{ id: 'o1', name: 'Alone', orgKey: { grant: { envelope: 'g' } } },
		{ id: 'o2', name: 'Shared', orgKey: { grant: { envelope: 'g' } } },
		// A member without the org key: not the owner's to lose.
		{ id: 'o3', name: 'Member', orgKey: { grant: null } },
		{ id: 'o4', name: 'Down', orgKey: { grant: { envelope: 'g' } } },
	];
	orgApi.listMembers.mockImplementation(async (orgId: string) => {
		if (orgId === 'o4') throw new Error('network');
		return [
			{
				userId: 'u1',
				role: 'owner',
				service: false,
				orgKeyGranted: true,
			},
			// A service account or a plain member cannot approve a recovery.
			{
				userId: 'svc',
				role: 'admin',
				service: true,
				orgKeyGranted: true,
			},
			{
				userId: 'u4',
				role: 'member',
				service: false,
				orgKeyGranted: true,
			},
			...(orgId === 'o2'
				? [
						{
							userId: 'u3',
							role: 'admin',
							service: false,
							orgKeyGranted: true,
						},
					]
				: []),
		];
	});
	expect(await useEmergencyStore().soleKeyOrgs()).toEqual({
		sole: ['Alone'],
		unchecked: ['Down'],
	});
	expect(orgApi.listMembers).toHaveBeenCalledTimes(3);
});

// Pins

test('an unconfirmed contact gets no wraps and asks for the fingerprint first; confirming pins the listed key and uploads', async () => {
	const fresh = owned({ kind: 'takeover', ownerPin: null });
	api.getEmergency.mockResolvedValue(state([fresh]));
	const store = useEmergencyStore();
	await store.refresh();
	expect(api.putWraps).not.toHaveBeenCalled();
	expect(store.needsConfirm.get('c1')).toBe('new');

	crypto.sealUserData.mockResolvedValue('pin');
	api.putPin.mockImplementation(async () => {
		api.getEmergency.mockResolvedValue(
			state([{ ...fresh, ownerPin: 'pin' }])
		);
	});
	await store.confirmKey('c1', { keyId: 4, publicKey: b64(GRANTEE_PK) });
	// Sealed with the user data key, bound to the owner and the contact.
	expect(crypto.sealUserData).toHaveBeenCalledWith(
		50,
		'emergency-pin',
		'u1',
		'c1',
		{ keyId: 4, publicKey: b64(GRANTEE_PK) }
	);
	expect(api.putPin).toHaveBeenCalledWith('c1', 'pin');
	expect(api.putWraps).toHaveBeenCalledOnce();
	expect(store.needsConfirm.size).toBe(0);
	expect(store.pinned.has('c1')).toBe(true);
});

test('a listed key that differs from the pin, or a pin that does not open, stops the uploads and asks again as changed', async () => {
	api.getEmergency.mockResolvedValue(
		state([
			owned({
				id: 'c1',
				kind: 'takeover',
				stale: true,
				ownerPin: 'other',
			}),
			owned({ id: 'c2', kind: 'takeover', ownerPin: 'broken' }),
			// The person rotated their key: the pin names the old one.
			owned({
				id: 'c3',
				kind: 'takeover',
				stale: true,
				grantee: {
					userId: 'u3',
					name: 'Cy',
					email: 'cy@x.y',
					key: { keyId: 5, publicKey: b64(GRANTEE_PK) },
				},
			}),
		])
	);
	const store = useEmergencyStore();
	await store.refresh();
	expect(api.putWraps).not.toHaveBeenCalled();
	expect([...store.needsConfirm]).toEqual([
		['c1', 'changed'],
		['c2', 'changed'],
		['c3', 'changed'],
	]);
	// Each pin opens only as the owner's pin of its contact.
	expect(crypto.openUserData).toHaveBeenCalledWith(
		50,
		'emergency-pin',
		'u1',
		'c1',
		'other'
	);
});

test('without the user data key (vault not loaded) nothing counts as confirmed', async () => {
	items.userDataKey.mockImplementation(() => {
		throw new Error('NOT_LOADED');
	});
	api.getEmergency.mockResolvedValue(state([owned({})]));
	await useEmergencyStore().refresh();
	expect(api.putWraps).not.toHaveBeenCalled();
});

test('refresh runs once at a time; a change waits for a running one and reads again', async () => {
	api.getEmergency.mockResolvedValue(state([]));
	const store = useEmergencyStore();
	await Promise.all([store.refresh(), store.refresh(), store.refresh()]);
	expect(api.getEmergency).toHaveBeenCalledOnce();
	api.step.mockResolvedValue(undefined);
	const running = store.refresh();
	await store.reject('c1');
	await running;
	expect(api.getEmergency).toHaveBeenCalledTimes(3);
});

// Own key changed (trusted person)

test('a granted vault that no longer opens with the own key is named as outdated; a takeover says so too', async () => {
	api.getEmergency.mockResolvedValue(
		state(
			[],
			[trusted({}), granted()].map((c, i) => ({ ...c, id: `c${i + 1}` }))
		)
	);
	vaultApi.sync.mockResolvedValue(
		syncOf([
			vaultDto('e1', {
				via: 'emergency',
				emergency: { contactId: 'c1', ownerName: 'Ann' },
			}),
		])
	);
	crypto.unwrapEmergencyVaultKey.mockRejectedValue(
		new Error('DECRYPT_FAILED')
	);
	const store = useEmergencyStore();
	await store.refresh();
	expect([...store.outdated]).toEqual(['c1']);

	crypto.unwrapEmergencyAccountKey.mockRejectedValue(
		new Error('DECRYPT_FAILED')
	);
	await expect(store.takeover('c2', 'New-Pw!x7Qz9Lm2Xv')).rejects.toThrow(
		'EMERGENCY_KEYS_OUTDATED'
	);
	expect(api.takeover).not.toHaveBeenCalled();
});

// Attachments

test('an attachment of granted view access opens again with the listed owner key and every handle is freed', async () => {
	api.getEmergency.mockResolvedValue(state([], [trusted({})]));
	vaultApi.sync.mockResolvedValue(
		syncOf(
			[
				vaultDto('e1', {
					via: 'emergency',
					emergency: { contactId: 'c1', ownerName: 'Ann' },
				}),
			],
			[
				{
					...itemDto('i1', 'e1'),
					attachments: [
						{
							id: 'a1',
							size: 140,
							meta: 'meta',
							itemKeyVersion: 1,
							createdAt: '2026-12-01T00:00:00Z',
						},
					],
				},
			]
		)
	);
	crypto.unwrapEmergencyVaultKey.mockResolvedValueOnce(90);
	crypto.openAttachmentMeta.mockResolvedValue({
		fileKeyHandle: 95,
		name: 'scan.pdf',
		size: 100,
		mime: 'application/pdf',
	});
	const store = useEmergencyStore();
	await store.refresh();
	expect(store.attachments.get('i1')?.[0]).toMatchObject({
		id: 'a1',
		name: 'scan.pdf',
	});

	crypto.releaseKey.mockClear();
	crypto.unwrapEmergencyVaultKey.mockResolvedValueOnce(91);
	crypto.openItemKey.mockResolvedValueOnce(92);
	const file = {
		name: 'scan.pdf',
		mime: 'application/pdf',
		data: new Blob(),
	};
	download.downloadOpened.mockResolvedValue(file);
	expect(await store.downloadAttachment('i1', 'a1')).toBe(file);
	expect(crypto.unwrapEmergencyVaultKey).toHaveBeenLastCalledWith(
		1,
		'grant-e1',
		OWNER_PK,
		'c1',
		'e1',
		1
	);
	expect(download.downloadOpened.mock.calls[0].slice(1, 5)).toEqual([
		expect.objectContaining({ fileKeyHandle: 95 }),
		'i1',
		'a1',
		140,
	]);
	expect(
		crypto.releaseKey.mock.calls.map(([h]) => h as number).sort()
	).toEqual([91, 92, 95]);

	// A failure frees them too; an ended access is not tried at all.
	crypto.releaseKey.mockClear();
	crypto.unwrapEmergencyVaultKey.mockResolvedValueOnce(93);
	crypto.openItemKey.mockResolvedValueOnce(94);
	download.downloadOpened.mockRejectedValue(new Error('AT-NF'));
	await expect(store.downloadAttachment('i1', 'a1')).rejects.toThrow('AT-NF');
	expect(
		crypto.releaseKey.mock.calls.map(([h]) => h as number).sort()
	).toEqual([93, 94, 95]);
	store.trusted = [trusted({ state: 'revoked' })] as never;
	await expect(store.downloadAttachment('i1', 'a1')).rejects.toThrow(
		'EM-STATE'
	);
});
