import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const crypto = vi.hoisted(() => ({
	setupAccount: vi.fn(),
	newSymmetricKey: vi.fn(),
	wrapUserDataKey: vi.fn(),
	unlockAccount: vi.fn(),
	unwrapMembershipRecovery: vi.fn(),
	wrapMembershipKey: vi.fn(),
	publicKeyOf: vi.fn(),
	proveKeyPossession: vi.fn(),
	releaseKey: vi.fn(),
	lockAll: vi.fn(),
}));
const keys = vi.hoisted(() => ({
	getMyKeys: vi.fn(),
	setPending: vi.fn(),
	cancelPending: vi.fn(),
}));
const api = vi.hoisted(() => ({
	recoveryOrgs: vi.fn(),
	requestRecovery: vi.fn(),
	listRequests: vi.fn(),
	approve: vi.fn(),
	deleteRequest: vi.fn(),
}));
const vaultApi = vi.hoisted(() => ({
	proofChallenge: vi.fn(),
	sendProof: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/keysApi', () => keys);
vi.mock('../lib/recoveryApi', () => api);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('../lib/orgApi', () => ({ listKeyRequests: vi.fn() }));
vi.mock('../lib/authClient', () => ({ authClient: {} }));

import { toB64 } from '../lib/vaultApi';
import type { RecoveryRequestDto } from '../lib/recoveryApi';
import type { MemberDto } from '../lib/orgApi';
import { useOrgsStore } from './orgs';
import { useRecoveryStore } from './recovery';
import { useSessionStore } from './session';
import { useVaultStore } from './vault';

const STRONG = 'correct horse battery staple 42!';
const wrap = (n: number) => ({
	kdfSalt: new Uint8Array([n]),
	kdfParams: { m: 19456, t: 2, p: 1 },
	envelope: `wv1.xc20p.a.${n}`,
});
const codes = Array.from({ length: 8 }, (_, i) => ({
	code: `CODE-${i}`,
	label: `L${i}`,
	wrap: wrap(i),
}));
const NEW_PUBLIC = new Uint8Array(32).fill(3);
const OLD_PUBLIC = new Uint8Array(32).fill(7);
const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status });
const active = (pending: object | null = null) => ({
	keyId: 2,
	publicKey: OLD_PUBLIC,
	wraps: [{ id: 'p', type: 'password', label: null, ...wrap(1) }],
	pending,
});

function stores() {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c', name: 'Ann' };
	return { vault: useVaultStore(), recovery: useRecoveryStore() };
}

beforeEach(() => {
	vi.resetAllMocks();
	localStorage.clear();
	crypto.setupAccount.mockResolvedValue({
		publicKey: NEW_PUBLIC,
		password: wrap(9),
		recovery: codes,
		keyHandle: 5,
	});
	crypto.newSymmetricKey.mockResolvedValue(6);
	crypto.wrapUserDataKey.mockResolvedValue('wv1.xc20p.data');
	crypto.publicKeyOf.mockResolvedValue(OLD_PUBLIC);
	crypto.proveKeyPossession.mockResolvedValue(new Uint8Array(32));
	crypto.releaseKey.mockResolvedValue(undefined);
	vaultApi.proofChallenge.mockResolvedValue({
		id: 'c1',
		serverPublicKey: new Uint8Array(32),
		nonce: new Uint8Array(32),
	});
});
afterEach(async () => {
	await useVaultStore().lock();
});

// Member

test('the member flow sets up key id + 1 with a fresh data key, sends pending and one request per chosen org, shows the codes once', async () => {
	const { vault, recovery } = stores();
	keys.getMyKeys.mockResolvedValue(active());
	api.requestRecovery.mockResolvedValue({ id: 'r' });
	await recovery.requestThroughOrgs(STRONG, ['o1', 'o3']);

	expect(crypto.setupAccount).toHaveBeenCalledWith('u1', 3, STRONG);
	expect(crypto.newSymmetricKey).toHaveBeenCalledOnce();
	// The new random data key is sealed with the new account key, never a
	// derived one.
	expect(crypto.wrapUserDataKey).toHaveBeenCalledWith(6, 5, 'u1', 3);
	expect(keys.setPending).toHaveBeenCalledWith({
		keyId: 3,
		publicKey: NEW_PUBLIC,
		password: wrap(9),
		recovery: codes.map((c) => ({ ...c.wrap, label: c.label })),
		dataKeyWrap: 'wv1.xc20p.data',
	});
	expect(api.requestRecovery.mock.calls).toEqual([
		['o1', 3],
		['o3', 3],
	]);
	expect(vault.recoveryCodes).toEqual(codes.map((c) => c.code));
	// Both handles are freed; the vault stays locked.
	expect(crypto.releaseKey).toHaveBeenCalledWith(5);
	expect(crypto.releaseKey).toHaveBeenCalledWith(6);
	expect(vault.status).toBe('locked');
	// The wait view reads out this key, never the server's.
	expect(recovery.ownPendingKey()).toEqual({
		keyId: 3,
		publicKey: toB64(NEW_PUBLIC),
	});
});

test('a weak password stops the member flow before any key; A-RA on pending reaches the caller and frees the handles', async () => {
	const { vault, recovery } = stores();
	keys.getMyKeys.mockResolvedValue(active());
	await expect(
		recovery.requestThroughOrgs('passwordpassword', ['o1'])
	).rejects.toThrow('WEAK_PASSWORD');
	expect(crypto.setupAccount).not.toHaveBeenCalled();

	keys.setPending.mockRejectedValue(apiError('A-RA', 403));
	await expect(
		recovery.requestThroughOrgs(STRONG, ['o1'])
	).rejects.toMatchObject({ code: 'A-RA' });
	expect(api.requestRecovery).not.toHaveBeenCalled();
	expect(vault.recoveryCodes).toEqual([]);
	expect(crypto.releaseKey).toHaveBeenCalledWith(5);
	expect(crypto.releaseKey).toHaveBeenCalledWith(6);
});

test('a refused request still shows the codes: the pending key is stored', async () => {
	const { vault, recovery } = stores();
	keys.getMyKeys.mockResolvedValue(active());
	api.requestRecovery
		.mockRejectedValueOnce(apiError('RC-NW', 409))
		.mockResolvedValueOnce({ id: 'r' });
	await recovery.requestThroughOrgs(STRONG, ['o1', 'o2']);
	expect(api.requestRecovery).toHaveBeenCalledTimes(2);
	expect(vault.recoveryCodes).toHaveLength(8);
	// The reason stays with its org, for the wait view.
	expect([...recovery.requestErrors.keys()]).toEqual(['o1']);
	expect(recovery.requestErrors.get('o1')).toMatchObject({ code: 'RC-NW' });

	// Asked again for the same pending key; A-RA reaches the caller.
	api.requestRecovery.mockReset();
	api.requestRecovery
		.mockRejectedValueOnce(apiError('A-RA', 403))
		.mockResolvedValueOnce({ id: 'r2' });
	await expect(recovery.retryRequest('o1')).rejects.toMatchObject({
		code: 'A-RA',
	});
	await recovery.retryRequest('o1');
	expect(api.requestRecovery.mock.calls).toEqual([
		['o1', 3],
		['o1', 3],
	]);
	expect(recovery.requestErrors.size).toBe(0);
});

test('storage that refuses the pending key still sends the requests and shows the codes', async () => {
	const { vault, recovery } = stores();
	keys.getMyKeys.mockResolvedValue(active());
	api.requestRecovery.mockResolvedValue({ id: 'r' });
	const setItem = vi
		.spyOn(Storage.prototype, 'setItem')
		.mockImplementation(() => {
			throw new DOMException('full', 'QuotaExceededError');
		});
	try {
		await recovery.requestThroughOrgs(STRONG, ['o1']);
	} finally {
		setItem.mockRestore();
	}
	expect(api.requestRecovery).toHaveBeenCalledOnce();
	expect(vault.recoveryCodes).toHaveLength(8);
	// The wait view says so after the codes.
	expect(recovery.keyNotStored).toBe(true);
	await recovery.requestThroughOrgs(STRONG, ['o1']);
	expect(recovery.keyNotStored).toBe(false);
});

test('unlocking with the old password while a key is pending shows the banner; cancel deletes the pending key', async () => {
	const { vault, recovery } = stores();
	const pending = { keyId: 3, publicKey: 'AwM=', createdAt: '2026-12-10' };
	keys.getMyKeys.mockResolvedValue(active(pending));
	crypto.unlockAccount.mockResolvedValue(4);
	await vault.unlock('old master password');
	expect(recovery.pending).toEqual(pending);

	// The DELETE needs the proof: a new session proves first.
	keys.cancelPending
		.mockRejectedValueOnce(apiError('K-PR', 403))
		.mockResolvedValueOnce(undefined);
	localStorage.setItem(
		'wirevault.recoveryKey.u1',
		JSON.stringify({ keyId: 3, publicKey: 'AwM=' })
	);
	await recovery.cancelPending();
	expect(keys.cancelPending).toHaveBeenCalledTimes(2);
	expect(recovery.pending).toBeNull();
	expect(recovery.ownPendingKey()).toBeNull();

	// Cancelled on another device meanwhile (K-PEND): the banner goes too;
	// any other failure keeps it.
	recovery.pending = pending;
	keys.cancelPending.mockRejectedValueOnce(apiError('K-PEND', 409));
	await recovery.cancelPending();
	expect(recovery.pending).toBeNull();
	recovery.pending = pending;
	keys.cancelPending.mockRejectedValueOnce(apiError('RL', 429));
	await expect(recovery.cancelPending()).rejects.toMatchObject({
		code: 'RL',
	});
	expect(recovery.pending).toEqual(pending);

	// Without a pending key there is no banner.
	keys.getMyKeys.mockResolvedValue(active());
	await vault.lock();
	await vault.unlock('old master password');
	expect(recovery.pending).toBeNull();
});

test('a K-PF on a proof locks the client with the key-changed message', async () => {
	const { vault } = stores();
	keys.getMyKeys.mockResolvedValue(active());
	crypto.unlockAccount.mockResolvedValue(4);
	await vault.unlock('old master password');
	expect(vault.keyChanged).toBe(false);

	// Another org approved a recovery: this session's proof is gone and the
	// old key no longer proves.
	vaultApi.sendProof.mockRejectedValue(apiError('K-PF', 403));
	const action = vi.fn().mockRejectedValue(apiError('K-PR', 403));
	await expect(vault.withProof(action)).rejects.toMatchObject({
		code: 'K-PF',
	});
	expect(action).toHaveBeenCalledOnce();
	expect(vault.status).toBe('locked');
	expect(vault.keyChanged).toBe(true);
	expect(() => vault.unlockedKeys()).toThrow('LOCKED');

	// A lock that fails itself still reports K-PF.
	crypto.unlockAccount.mockResolvedValue(4);
	vaultApi.sendProof.mockResolvedValueOnce(undefined);
	await vault.unlock('pw');
	crypto.lockAll.mockRejectedValueOnce(new Error('worker gone'));
	await expect(vault.withProof(action)).rejects.toMatchObject({
		code: 'K-PF',
	});
	expect(vault.status).toBe('locked');

	// The next unlock clears the message.
	vaultApi.sendProof.mockResolvedValue(undefined);
	await vault.unlock('new master password');
	expect(vault.keyChanged).toBe(false);
});

// Admin

const ORG_PUBLIC = 'T1JHS0VZ';
const MEMBER_PUBLIC = new Uint8Array(32).fill(8);
const request: RecoveryRequestDto = {
	id: 'rq1',
	memberId: 'm2',
	userId: 'u2',
	name: 'Bob',
	email: 'bob@x.y',
	createdAt: '2026-12-10T10:00:00Z',
	userKey: { keyId: 3, publicKey: toB64(NEW_PUBLIC) },
	membershipKey: { keyId: 2, publicKey: toB64(MEMBER_PUBLIC) },
	recovery: { orgKeyId: 4, envelope: 'wv1.x25519-xc20p.rec' },
};
const listed = (publicKey = toB64(MEMBER_PUBLIC)) =>
	({
		memberId: 'm2',
		userId: 'u2',
		name: 'Bob',
		email: 'bob@x.y',
		role: 'member',
		joinedAt: '',
		key: { keyId: 2, publicKey },
		orgKeyGranted: false,
		recovery: true,
	}) as MemberDto;

function admin() {
	const s = stores();
	const orgs = useOrgsStore();
	orgs.openedOrgKey = vi.fn(() => ({
		envelope: 'e',
		keyId: 4,
		publicKey: ORG_PUBLIC,
		handle: 11,
	}));
	crypto.unwrapMembershipRecovery.mockResolvedValue(12);
	crypto.publicKeyOf.mockResolvedValue(MEMBER_PUBLIC);
	crypto.wrapMembershipKey.mockResolvedValue('wv1.x25519-xc20p.new');
	return s;
}

test('an admin approval opens the recovery wrap with the org key, refuses when the opened public key differs from the member list, and wraps to the target user key', async () => {
	const { recovery } = admin();
	api.approve
		.mockRejectedValueOnce(apiError('K-PR', 403))
		.mockResolvedValue(undefined);
	// The proof comes from an unlocked vault.
	keys.getMyKeys.mockResolvedValue(active());
	crypto.unlockAccount.mockResolvedValue(4);
	crypto.publicKeyOf.mockResolvedValueOnce(OLD_PUBLIC);
	await useVaultStore().unlock('pw');

	await recovery.approve('o1', request, listed());
	expect(crypto.unwrapMembershipRecovery).toHaveBeenCalledWith(
		11,
		'wv1.x25519-xc20p.rec',
		'o1',
		4,
		'm2',
		2
	);
	expect(crypto.wrapMembershipKey).toHaveBeenCalledWith(
		12,
		NEW_PUBLIC,
		'u2',
		'o1',
		2
	);
	expect(api.approve).toHaveBeenLastCalledWith('rq1', 'wv1.x25519-xc20p.new');
	expect(crypto.releaseKey).toHaveBeenCalledWith(12);

	// The opened key is not the listed one: nothing is wrapped or sent.
	vi.clearAllMocks();
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(9));
	await expect(recovery.approve('o1', request, listed())).rejects.toThrow(
		'RECOVERY_MISMATCH'
	);
	expect(crypto.wrapMembershipKey).not.toHaveBeenCalled();
	expect(api.approve).not.toHaveBeenCalled();
	expect(crypto.releaseKey).toHaveBeenCalledWith(12);

	// The member list names another key than the request: nothing is opened.
	vi.clearAllMocks();
	await expect(
		recovery.approve('o1', request, listed(ORG_PUBLIC))
	).rejects.toThrow('RECOVERY_MISMATCH');
	await expect(recovery.approve('o1', request, undefined)).rejects.toThrow(
		'RECOVERY_MISMATCH'
	);
	expect(crypto.unwrapMembershipRecovery).not.toHaveBeenCalled();

	// A wrap to another org key version than the one opened: refused too.
	await expect(
		recovery.approve(
			'o1',
			{ ...request, recovery: { ...request.recovery, orgKeyId: 3 } },
			listed()
		)
	).rejects.toThrow('RECOVERY_MISMATCH');
	expect(crypto.unwrapMembershipRecovery).not.toHaveBeenCalled();
});

test('the store refuses to approve the own request', async () => {
	const { recovery } = admin();
	await expect(
		recovery.approve('o1', { ...request, userId: 'u1' }, listed())
	).rejects.toThrow('RC-SELF');
	expect(crypto.unwrapMembershipRecovery).not.toHaveBeenCalled();
	expect(api.approve).not.toHaveBeenCalled();
});

test('a failed approval frees the opened membership key', async () => {
	const { recovery } = admin();
	api.approve.mockRejectedValue(apiError('A-RA', 403));
	await expect(
		recovery.approve('o1', request, listed())
	).rejects.toMatchObject({ code: 'A-RA' });
	expect(crypto.releaseKey).toHaveBeenCalledWith(12);
});

test('locking clears the not-stored notice', async () => {
	const { vault, recovery } = stores();
	recovery.keyNotStored = true;
	await vault.lock();
	expect(recovery.keyNotStored).toBe(false);
});
