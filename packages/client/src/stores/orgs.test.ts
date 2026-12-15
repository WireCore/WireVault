import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { OrgDto } from '../lib/vaultApi';

const PUBLIC_KEY = new Uint8Array(32).fill(7);
const MEMBER_PK = new Uint8Array(32).fill(3);
const ORG_PK = new Uint8Array(32).fill(4);
const OTHER_PK = new Uint8Array(32).fill(5);
const crypto = vi.hoisted(() => ({
	newKeyPair: vi.fn(),
	wrapMembershipKey: vi.fn(),
	wrapMembershipRecovery: vi.fn(),
	unwrapMembershipKey: vi.fn(),
	wrapOrgKey: vi.fn(),
	unwrapOrgKey: vi.fn(),
	publicKeyOf: vi.fn(),
	wrapVaultKey: vi.fn(),
	releaseKey: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({
	putOrgKeys: vi.fn(),
	putMembershipKey: vi.fn(),
	putMembershipRecovery: vi.fn(),
	listKeyRequests: vi.fn(),
	listMembers: vi.fn(),
	fulfilKeyRequest: vi.fn(),
}));
const api = vi.hoisted(() => ({ sync: vi.fn() }));
const items = vi.hoisted(() => ({
	vaultKey: vi.fn(),
	load: vi.fn(),
	vaults: [] as { id: string; orgId: string | null; role: string }[],
	dataVaults: [] as { id: string; orgId: string | null; role: string }[],
	staleItems: new Set<string>(),
}));
const auth = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/authClient', () => ({
	authClient: { organization: { create: auth.create } },
}));
// The sealed account keys seen at unlock.
const sealed = vi.hoisted(() => ({ keys: [] as object[] }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({ handle: 1, publicKey: PUBLIC_KEY }),
		withProof: <T>(action: () => Promise<T>) => action(),
		get sealed() {
			return sealed.keys;
		},
	}),
}));
vi.mock('./items', () => ({ useItemsStore: () => items }));

import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status, body: null });
const orgKey = (grant: boolean) => ({
	keyId: 1,
	publicKey: b64(ORG_PK),
	stale: false,
	grant: grant ? { envelope: 'wv1.org-grant' } : null,
});
const memberKey = {
	keyId: 1,
	publicKey: b64(MEMBER_PK),
	privateWrap: 'wv1.member-wrap',
	recovery: null,
	stale: false,
};
const orgDto = (over: Partial<OrgDto> = {}): OrgDto => ({
	id: 'o1',
	name: 'Acme',
	slug: 'acme-x',
	role: 'owner',
	policy: {
		adminsSeeAllVaults: true,
		recoveryEnabled: false,
		exportAllowed: true,
	},
	orgKey: orgKey(true),
	membership: { memberId: 'm1', key: memberKey },
	teams: [],
	pendingKeyRequests: 0,
	...over,
});
const orgKeyRequest = (id: string) => ({
	id,
	orgId: 'o1',
	kind: 'org_key' as const,
	keyId: 1,
	member: {
		memberId: 'm2',
		userId: 'u2',
		name: 'Bo',
		key: { keyId: 1, publicKey: b64(OTHER_PK) },
	},
	org: { keyId: 1, publicKey: b64(ORG_PK) },
});

// A member as the members list shows them (D38).
const listed = (memberId: string, key: Uint8Array | string, keyId = 1) => ({
	memberId,
	key: { keyId, publicKey: typeof key === 'string' ? key : b64(key) },
});

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	let next = 40;
	crypto.newKeyPair.mockImplementation(async () => {
		next++;
		return { handle: next, publicKey: new Uint8Array(32).fill(next) };
	});
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.unwrapOrgKey.mockResolvedValue(30);
	crypto.publicKeyOf.mockImplementation(async (handle: number) =>
		handle === 20 ? MEMBER_PK : handle === 30 ? ORG_PK : PUBLIC_KEY
	);
	crypto.wrapMembershipKey.mockResolvedValue('wv1.member-new');
	crypto.wrapOrgKey.mockResolvedValue('wv1.org-new');
	crypto.wrapVaultKey.mockResolvedValue('wv1.vault-org');
	crypto.releaseKey.mockResolvedValue(undefined);
	orgApi.listKeyRequests.mockResolvedValue([]);
	orgApi.listMembers.mockResolvedValue([listed('m2', OTHER_PK)]);
	items.vaults = [];
	sealed.keys = [];
});

test('openChain opens the membership and org key and checks them against the sync', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	expect(crypto.unwrapMembershipKey).toHaveBeenCalledWith(
		1,
		'wv1.member-wrap',
		'u1',
		'o1',
		1
	);
	expect(crypto.unwrapOrgKey).toHaveBeenCalledWith(
		20,
		'wv1.org-grant',
		'o1',
		1,
		'm1'
	);
	expect(orgs.membershipHandle('o1')).toBe(20);
	expect(orgs.orgKeyHandle('o1')).toBe(30);
	expect(orgs.orgs[0].status).toBe('ready');

	// A server that names another public key than the private one has.
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	const other = useOrgsStore();
	crypto.publicKeyOf.mockResolvedValue(OTHER_PK);
	await other.openChain([orgDto()]);
	expect(other.membershipHandle('o1')).toBeUndefined();
	expect(crypto.releaseKey).toHaveBeenCalledWith(20);
});

test('afterSync creates a membership key for an org without one, wrapped to the verified public key', async () => {
	const orgs = useOrgsStore();
	const waiting = { memberId: 'm1', key: null };
	await orgs.openChain([
		orgDto({ role: 'member', orgKey: orgKey(false), membership: waiting }),
	]);
	expect(orgs.orgs[0].status).toBe('needs-membership-key');
	api.sync.mockResolvedValue({
		orgs: [orgDto({ role: 'member', orgKey: orgKey(false) })],
	});
	await orgs.afterSync();
	// Wrapped to the key of `unlockedKeys()`, not to anything from the sync.
	expect(crypto.wrapMembershipKey).toHaveBeenCalledWith(
		41,
		PUBLIC_KEY,
		'u1',
		'o1',
		1
	);
	expect(orgApi.putMembershipKey).toHaveBeenCalledWith('o1', {
		keyId: 1,
		publicKey: b64(new Uint8Array(32).fill(41)),
		privateWrap: 'wv1.member-new',
	});
	expect(orgApi.putOrgKeys).not.toHaveBeenCalled();
	expect(crypto.releaseKey).toHaveBeenCalledWith(41);
	// Re-synchronised: the stored key is opened like any other.
	expect(api.sync).toHaveBeenCalledOnce();
	expect(orgs.orgs[0].status).toBe('ready');
	expect(orgs.membershipHandle('o1')).toBe(20);
});

test('afterSync creates org keys once for an owner of a keyless org; 409 O-KE triggers a resync instead of a second key', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto({ orgKey: null })]);
	expect(orgs.orgs[0].status).toBe('needs-org-keys');
	orgApi.putOrgKeys.mockRejectedValueOnce(apiError('O-KE', 409));
	api.sync.mockResolvedValue({ orgs: [orgDto({ orgKey: orgKey(false) })] });
	await orgs.afterSync();
	// Wrapped to the own, opened membership key.
	expect(crypto.wrapOrgKey).toHaveBeenCalledWith(
		41,
		MEMBER_PK,
		'o1',
		1,
		'm1'
	);
	expect(orgApi.putOrgKeys).toHaveBeenCalledWith('o1', {
		keyId: 1,
		publicKey: b64(new Uint8Array(32).fill(41)),
		grant: { envelope: 'wv1.org-new' },
	});
	expect(crypto.releaseKey).toHaveBeenCalledWith(41);
	expect(api.sync).toHaveBeenCalledOnce();
	expect(orgs.orgs[0].status).toBe('waiting-org-key');
	expect(orgs.lastError).toBeNull();
	await orgs.afterSync();
	expect(orgApi.putOrgKeys).toHaveBeenCalledOnce();
});

test('two syncs at once create the org keys once: the second waits for the first', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto({ orgKey: null })]);
	let done!: () => void;
	orgApi.putOrgKeys.mockReturnValue(
		new Promise<void>((resolve) => (done = resolve))
	);
	api.sync.mockResolvedValue({ orgs: [orgDto({ orgKey: orgKey(false) })] });
	const first = orgs.afterSync();
	const second = orgs.afterSync();
	await vi.waitFor(() => expect(orgApi.putOrgKeys).toHaveBeenCalled());
	done();
	await Promise.all([first, second]);
	expect(orgApi.putOrgKeys).toHaveBeenCalledOnce();
	expect(crypto.newKeyPair).toHaveBeenCalledOnce();
	expect(orgs.lastError).toBeNull();
});

test('an owner without a membership key sends it along with the org keys', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([
		orgDto({ orgKey: null, membership: { memberId: 'm1', key: null } }),
	]);
	api.sync.mockResolvedValue({ orgs: [orgDto()] });
	await orgs.afterSync();
	expect(orgApi.putMembershipKey).not.toHaveBeenCalled();
	expect(crypto.wrapMembershipKey).toHaveBeenCalledWith(
		41,
		PUBLIC_KEY,
		'u1',
		'o1',
		1
	);
	expect(crypto.wrapOrgKey).toHaveBeenCalledWith(
		42,
		new Uint8Array(32).fill(41),
		'o1',
		1,
		'm1'
	);
	expect(orgApi.putOrgKeys).toHaveBeenCalledWith('o1', {
		keyId: 1,
		publicKey: b64(new Uint8Array(32).fill(42)),
		membership: {
			publicKey: b64(new Uint8Array(32).fill(41)),
			privateWrap: 'wv1.member-new',
		},
		grant: { envelope: 'wv1.org-new' },
	});
	expect(orgs.orgs[0].status).toBe('ready');
});

test('createOrg creates the organisation with a slug, then its keys, then loads', async () => {
	const orgs = useOrgsStore();
	auth.create.mockResolvedValue({
		data: { id: 'o7', members: [{ id: 'm7' }] },
		error: null,
	});
	expect(await orgs.createOrg('Acme Corp!')).toBe('o7');
	const { name, slug } = auth.create.mock.calls[0][0] as {
		name: string;
		slug: string;
	};
	expect(name).toBe('Acme Corp!');
	expect(slug).toMatch(/^acme-corp-[0-9a-z]{6}$/);
	expect(crypto.wrapOrgKey).toHaveBeenCalledWith(
		42,
		new Uint8Array(32).fill(41),
		'o7',
		1,
		'm7'
	);
	expect(orgApi.putOrgKeys).toHaveBeenCalledWith(
		'o7',
		expect.objectContaining({
			membership: {
				publicKey: b64(new Uint8Array(32).fill(41)),
				privateWrap: 'wv1.member-new',
			},
		})
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(41);
	expect(crypto.releaseKey).toHaveBeenCalledWith(42);
	expect(items.load).toHaveBeenCalledOnce();
});

test('processKeyRequests fulfils org_key with wrapOrgKey to the member public key and vault_org with wrapVaultKey to the org public key', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	items.vaultKey.mockReturnValue({ handle: 60, version: 2, orgId: 'o1' });
	items.vaults = [{ id: 'v9', orgId: 'o1', role: 'manage' }];
	orgApi.listKeyRequests.mockResolvedValue([
		orgKeyRequest('r1'),
		{
			id: 'r2',
			orgId: 'o1',
			kind: 'vault_org',
			keyId: 1,
			vault: { id: 'v9', keyVersion: 2 },
			org: { keyId: 1, publicKey: b64(ORG_PK) },
		},
	]);
	await orgs.processKeyRequests();
	expect(crypto.wrapOrgKey).toHaveBeenCalledWith(30, OTHER_PK, 'o1', 1, 'm2');
	expect(items.vaultKey).toHaveBeenCalledWith('v9');
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(60, ORG_PK, 'v9', 2);
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r1', { envelope: 'wv1.org-new' }],
		['r2', { envelope: 'wv1.vault-org', orgKeyId: 1 }],
	]);
	expect(orgs.lastError).toBeNull();
});

test('processKeyRequests handles at most 50 requests per pass', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	orgApi.listKeyRequests.mockResolvedValue(
		Array.from({ length: 60 }, (_, i) => orgKeyRequest(`r${i}`))
	);
	await orgs.processKeyRequests();
	expect(orgApi.fulfilKeyRequest).toHaveBeenCalledTimes(50);
});

test('processKeyRequests skips KR-GONE and stops on other errors with lastError set', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	orgApi.listKeyRequests.mockResolvedValue(
		['r1', 'r2', 'r3', 'r4'].map(orgKeyRequest)
	);
	orgApi.fulfilKeyRequest
		.mockRejectedValueOnce(apiError('KR-GONE', 409))
		.mockRejectedValueOnce(apiError('KR-NF', 404))
		.mockRejectedValueOnce(apiError('INTERNAL', 500))
		.mockResolvedValue(undefined);
	await orgs.processKeyRequests();
	expect(orgApi.fulfilKeyRequest).toHaveBeenCalledTimes(3);
	expect(orgs.lastError).toMatchObject({ code: 'INTERNAL' });
	// The next pass starts clean.
	orgApi.listKeyRequests.mockResolvedValue([]);
	await orgs.processKeyRequests();
	expect(orgs.lastError).toBeNull();
});

const vaultOrgRequest = (id: string, vaultId: string, orgId = 'o1') => ({
	id,
	orgId,
	kind: 'vault_org' as const,
	keyId: 1,
	vault: { id: vaultId, keyVersion: 1 },
	org: { keyId: 1, publicKey: b64(ORG_PK) },
});

test('processKeyRequests never wraps a private vault or a vault of another org, and goes on', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto(), orgDto({ id: 'o2', slug: 'b' })]);
	// How each key opened: the user key, o2's chain, o1's chain.
	items.vaultKey.mockImplementation((id: string) => ({
		handle: 60,
		version: 1,
		orgId: id === 'private' ? null : id === 'of-o2' ? 'o2' : 'o1',
	}));
	items.vaults = [
		// Labelled as o1's by the server, but its key opened with the user key.
		{ id: 'private', orgId: 'o1', role: 'manage' },
		{ id: 'of-o2', orgId: 'o2', role: 'manage' },
		{ id: 'read-only', orgId: 'o1', role: 'read' },
		{ id: 'ok', orgId: 'o1', role: 'manage' },
	];
	orgApi.listKeyRequests.mockResolvedValue([
		vaultOrgRequest('r1', 'private'),
		vaultOrgRequest('r2', 'of-o2'),
		vaultOrgRequest('r3', 'read-only'),
		vaultOrgRequest('r4', 'unknown'),
		vaultOrgRequest('r5', 'ok'),
	]);
	await orgs.processKeyRequests();
	expect(crypto.wrapVaultKey).toHaveBeenCalledOnce();
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(60, ORG_PK, 'ok', 1);
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r5', { envelope: 'wv1.vault-org', orgKeyId: 1 }],
	]);
	// No member-targeted request: the members list is not loaded.
	expect(orgApi.listMembers).not.toHaveBeenCalled();
	expect(orgs.lastError).toBeNull();
});

test('processKeyRequests wraps the org key only in the opened version and public key', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	orgApi.listKeyRequests.mockResolvedValue([
		{ ...orgKeyRequest('r1'), keyId: 2 },
		{ ...orgKeyRequest('r2'), org: { keyId: 1, publicKey: b64(OTHER_PK) } },
		orgKeyRequest('r3'),
	]);
	await orgs.processKeyRequests();
	expect(crypto.wrapOrgKey).toHaveBeenCalledOnce();
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r3', { envelope: 'wv1.org-new' }],
	]);
});

test('a sync that swaps only the public key reopens the key and drops it', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	expect(orgs.membershipHandle('o1')).toBe(20);
	await orgs.openChain([
		orgDto({
			membership: {
				memberId: 'm1',
				key: { ...memberKey, publicKey: b64(OTHER_PK) },
			},
		}),
	]);
	expect(crypto.unwrapMembershipKey).toHaveBeenCalledTimes(2);
	expect(orgs.membershipHandle('o1')).toBeUndefined();
	expect(orgs.orgKeyHandle('o1')).toBeUndefined();
});

test('a key creation failure survives the next timer pass', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto({ orgKey: null })]);
	orgApi.putOrgKeys.mockRejectedValue(apiError('INTERNAL', 500));
	await orgs.afterSync();
	expect(orgs.lastError).toMatchObject({ code: 'INTERNAL' });
	await orgs.processKeyRequests();
	expect(orgs.lastError).toMatchObject({ code: 'INTERNAL' });
});

test('createOrg takes 409 O-KE as done, and loads before rethrowing any other failure', async () => {
	const orgs = useOrgsStore();
	auth.create.mockResolvedValue({
		data: { id: 'o7', members: [{ id: 'm7' }] },
		error: null,
	});
	items.load.mockResolvedValue(undefined);
	orgApi.putOrgKeys.mockRejectedValueOnce(apiError('O-KE', 409));
	expect(await orgs.createOrg('Acme')).toBe('o7');
	expect(items.load).toHaveBeenCalledOnce();
	orgApi.putOrgKeys.mockRejectedValueOnce(apiError('INTERNAL', 500));
	await expect(orgs.createOrg('Acme')).rejects.toMatchObject({
		code: 'INTERNAL',
	});
	expect(items.load).toHaveBeenCalledTimes(2);
});

test('org_key wraps only to the key the members list shows for that member; a differing or missing entry is skipped without POST', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto()]);
	const forMember = (
		id: string,
		memberId: string,
		key: string,
		keyId = 1
	) => ({
		...orgKeyRequest(id),
		member: {
			memberId,
			userId: 'u',
			name: 'X',
			key: { keyId, publicKey: key },
		},
	});
	orgApi.listMembers.mockResolvedValue([
		listed('m2', OTHER_PK),
		listed('m3', OTHER_PK, 2),
		// Malformed in the list and in the request alike.
		listed('m5', '%%%'),
	]);
	orgApi.listKeyRequests.mockResolvedValue([
		// The server's own key for a real member, not the one in the list.
		forMember('r1', 'm2', b64(PUBLIC_KEY)),
		forMember('r2', 'm4', b64(OTHER_PK)),
		forMember('r3', 'm3', b64(OTHER_PK)),
		forMember('r4', 'm5', '%%%'),
		forMember('r5', 'm2', b64(OTHER_PK)),
	]);
	await orgs.processKeyRequests();
	expect(orgApi.listMembers).toHaveBeenCalledOnce();
	expect(orgApi.listMembers).toHaveBeenCalledWith('o1');
	expect(crypto.wrapOrgKey.mock.calls).toEqual([
		[30, OTHER_PK, 'o1', 1, 'm2'],
	]);
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r5', { envelope: 'wv1.org-new' }],
	]);
	expect(orgs.lastError).toBeNull();

	// Without the members list nothing member-targeted is wrapped.
	orgApi.fulfilKeyRequest.mockClear();
	orgApi.listMembers.mockRejectedValue(apiError('INTERNAL', 500));
	await orgs.processKeyRequests();
	expect(orgApi.fulfilKeyRequest).not.toHaveBeenCalled();
	expect(orgs.lastError).toBeNull();
});

// Recovery wrap

const withRecovery = (
	recovery: { orgKeyId: number } | null,
	over: Partial<OrgDto> = {}
) =>
	orgDto({
		role: 'member',
		policy: {
			adminsSeeAllVaults: true,
			recoveryEnabled: true,
			exportAllowed: true,
		},
		membership: { memberId: 'm1', key: { ...memberKey, recovery } },
		...over,
	});

async function syncWith(dto: OrgDto) {
	const orgs = useOrgsStore();
	await orgs.openChain([dto]);
	api.sync.mockResolvedValue({ orgs: [dto] });
	await orgs.afterSync();
	return orgs;
}

test('with recovery on, an unlocked member wraps the opened membership key to the sync org key and stores it once', async () => {
	crypto.wrapMembershipRecovery.mockResolvedValue('wv1.recovery');
	await syncWith(withRecovery(null));
	expect(crypto.wrapMembershipRecovery).toHaveBeenCalledWith(
		20,
		ORG_PK,
		'o1',
		1,
		'm1',
		1
	);
	expect(orgApi.putMembershipRecovery).toHaveBeenCalledOnce();
	expect(orgApi.putMembershipRecovery).toHaveBeenCalledWith('o1', {
		orgKeyId: 1,
		envelope: 'wv1.recovery',
	});
});

test('no wrap while the org key is stale or missing, with recovery off, or when the stored org key id is current', async () => {
	const stale = { ...orgKey(false), stale: true };
	await syncWith(withRecovery(null, { orgKey: stale }));
	await syncWith(withRecovery(null, { orgKey: null }));
	await syncWith(
		withRecovery(null, {
			policy: {
				adminsSeeAllVaults: true,
				recoveryEnabled: false,
				exportAllowed: true,
			},
		})
	);
	await syncWith(withRecovery({ orgKeyId: 1 }));
	expect(crypto.wrapMembershipRecovery).not.toHaveBeenCalled();
	expect(orgApi.putMembershipRecovery).not.toHaveBeenCalled();
});

test('an old recovery org key id leads to a new wrap after org key rotation', async () => {
	crypto.wrapMembershipRecovery.mockResolvedValue('wv1.recovery');
	await syncWith(
		withRecovery(
			{ orgKeyId: 1 },
			{ orgKey: { ...orgKey(false), keyId: 2 } }
		)
	);
	expect(orgApi.putMembershipRecovery).toHaveBeenCalledWith('o1', {
		orgKeyId: 2,
		envelope: 'wv1.recovery',
	});
});

test('a failing recovery wrap is kept as the error and blocks nothing', async () => {
	crypto.wrapMembershipRecovery.mockResolvedValue('wv1.recovery');
	orgApi.putMembershipRecovery.mockRejectedValue(apiError('RO-ORD', 409));
	const orgs = await syncWith(withRecovery(null));
	expect(orgApi.listKeyRequests).toHaveBeenCalled();
	expect(orgs.lastError).toMatchObject({ code: 'RO-ORD' });
});

test('with a sealed key, an unreadable private vault and org show as locked, not as tampered; without one the tamper warning stays', async () => {
	// Org o1's membership key opens only with the old key; o2's opens.
	crypto.unwrapMembershipKey.mockImplementation(
		async (_account, wrap: string) => {
			if (wrap === 'wv1.old-wrap') throw new Error('DECRYPT_FAILED');
			return 20;
		}
	);
	const locked = orgDto({
		membership: {
			memberId: 'm1',
			key: { ...memberKey, privateWrap: 'wv1.old-wrap' },
		},
	});
	const open = orgDto({ id: 'o2', name: 'Open' });
	sealed.keys = [{ keyId: 1 }];
	const orgs = useOrgsStore();
	await orgs.openChain([locked, open]);
	expect(orgs.locked).toEqual(['o1']);
	expect(orgs.membershipHandle('o1')).toBeUndefined();
	expect(orgs.membershipHandle('o2')).toBe(20);
	// An org key that does not open is not a locked membership.
	crypto.unwrapOrgKey.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await orgs.openChain([orgDto({ id: 'o3' })]);
	expect(orgs.membershipHandle('o3')).toBe(20);
	expect(orgs.orgKeyHandle('o3')).toBeUndefined();
	expect(orgs.locked).toEqual([]);

	sealed.keys = [];
	await orgs.openChain([locked]);
	expect(orgs.locked).toEqual([]);
	expect(orgs.membershipHandle('o1')).toBeUndefined();
});

test('a dropped membership wrap (emergency takeover) needs the org recovery: no unwrap, not locked, no key creation over it', async () => {
	const dropped = orgDto({
		role: 'member',
		membership: {
			memberId: 'm1',
			key: { ...memberKey, privateWrap: '' },
		},
	});
	// Even with a sealed key it is not a locked membership.
	sealed.keys = [{ keyId: 1 }];
	const orgs = useOrgsStore();
	await orgs.openChain([dropped, orgDto({ id: 'o2', name: 'Open' })]);
	expect(orgs.recoveryNeeded).toEqual(['o1']);
	expect(orgs.locked).toEqual([]);
	expect(orgs.membershipHandle('o1')).toBeUndefined();
	expect(orgs.orgKeyHandle('o1')).toBeUndefined();
	expect(crypto.unwrapMembershipKey).toHaveBeenCalledOnce();
	expect(crypto.unwrapMembershipKey.mock.calls[0][1]).toBe('wv1.member-wrap');
	// Nothing is created in its place.
	await orgs.afterSync();
	expect(orgApi.putMembershipKey).not.toHaveBeenCalled();
	expect(orgApi.putOrgKeys).not.toHaveBeenCalled();
});
