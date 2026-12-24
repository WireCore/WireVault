import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const crypto = vi.hoisted(() => ({
	setupAccount: vi.fn(),
	setupNextAccount: vi.fn(),
	wrapUserDataKey: vi.fn(),
	unlockAccount: vi.fn(),
	importKey: vi.fn(),
	rewrapPassword: vi.fn(),
	newRecoveryCodes: vi.fn(),
	releaseKey: vi.fn(),
	lockAll: vi.fn(),
	publicKeyOf: vi.fn(),
	proveKeyPossession: vi.fn(),
	unwrapMembershipKey: vi.fn(),
	unwrapOrgKey: vi.fn(),
	openSealedAccount: vi.fn(),
	unwrapUserDataKey: vi.fn(),
	deriveUserDataKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	wrapVaultKey: vi.fn(),
	wrapMembershipKey: vi.fn(),
	openUserData: vi.fn(),
	sealUserData: vi.fn(),
	wrapEmergencyAccountKey: vi.fn(),
	openSendOwnerMeta: vi.fn(),
	sealSendOwnerMeta: vi.fn(),
	openSendRequestKey: vi.fn(),
	sealSendRequestKey: vi.fn(),
}));
const sendApi = vi.hoisted(() => ({
	listSends: vi.fn(),
	listRequests: vi.fn(),
}));
const emergencyApi = vi.hoisted(() => ({
	getEmergency: vi.fn(),
	putWraps: vi.fn(),
	putPin: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({ listKeyRequests: vi.fn() }));
const sessionAge = vi.hoisted(() => ({
	ms: 0,
	failure: null as Error | null,
	serverDate: undefined as string | undefined,
}));
const vaultApi = vi.hoisted(() => ({
	proofChallenge: vi.fn(),
	sendProof: vi.fn(),
	sync: vi.fn(),
	deleteVault: vi.fn(),
}));
const keys = vi.hoisted(() => ({
	getMyKeys: vi.fn(),
	createMyKeys: vi.fn(),
	replacePasswordWrap: vi.fn(),
	replaceRecoveryWraps: vi.fn(),
	markRecoveryUsed: vi.fn(),
	getEnvelopes: vi.fn(),
	mergeSealed: vi.fn(),
	deleteSealed: vi.fn(),
	rotate: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/keysApi', () => keys);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/emergencyApi', () => emergencyApi);
vi.mock('../lib/sendApi', async (original) => ({
	...(await original<object>()),
	...sendApi,
}));
vi.mock('../lib/authClient', () => ({
	authClient: {
		getSession: (options?: {
			fetchOptions?: {
				onResponse?: (c: { response: Response }) => void;
			};
		}) => {
			if (sessionAge.failure) return Promise.reject(sessionAge.failure);
			const now = Date.now();
			const date = sessionAge.serverDate ?? new Date(now).toUTCString();
			options?.fetchOptions?.onResponse?.({
				response: new Response(null, { headers: { date } }),
			});
			return Promise.resolve({
				data: {
					user: { id: 'u1', email: 'a@b.c' },
					session: {
						createdAt: new Date(
							Date.parse(date) - sessionAge.ms
						).toISOString(),
					},
				},
			});
		},
		signOut: vi.fn(),
	},
}));

import { ApiError } from '../lib/errors';
import type { StoredKeys } from '../lib/keysApi';
import { orgCall } from '../lib/orgAuth';
import { useSessionStore } from './session';
import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';
import { useRotationStore } from './rotation';
import { useSendsStore } from './sends';
import { setOfflineUnlock } from '../lib/offlineCache';
import { setAppStateSource, setPageAutoLock } from '../lib/autoLock';
import { useVaultStore } from './vault';

const STRONG = 'correct horse battery staple 42!';
const wrap = (n: number) => ({
	kdfSalt: new Uint8Array([n]),
	kdfParams: { m: 19456, t: 2, p: 1 },
	envelope: `wv1.xc20p.a.${n}`,
});
const codes = Array.from({ length: 8 }, (_, i) => ({
	code: `ABCD-${i}`,
	label: `L${i}`,
	wrap: wrap(i),
}));
const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status });
const stored = (wraps: object[]) => ({
	keyId: 1,
	publicKey: new Uint8Array(32).fill(7),
	wraps,
});

// Stores that auto-lock listen on the document: stop them between tests.
const created: ReturnType<typeof useVaultStore>[] = [];

function store() {
	setActivePinia(createPinia());
	useSessionStore().user = {
		id: 'u1',
		email: 'a@b.c',
		name: 'Ann',
	};
	const vault = useVaultStore();
	created.push(vault);
	return vault;
}

beforeEach(() => {
	vi.resetAllMocks();
	localStorage.clear();
	emergencyApi.getEmergency.mockResolvedValue({ contacts: [], trusted: [] });
	sendApi.listSends.mockResolvedValue([]);
	sendApi.listRequests.mockResolvedValue([]);
	crypto.setupAccount.mockResolvedValue({
		publicKey: new Uint8Array(32),
		password: wrap(9),
		recovery: codes,
		keyHandle: 5,
	});
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(7));
	crypto.proveKeyPossession.mockResolvedValue(new Uint8Array(32).fill(9));
	vaultApi.proofChallenge.mockResolvedValue({
		id: 'c1',
		serverPublicKey: new Uint8Array(32).fill(1),
		nonce: new Uint8Array(32).fill(2),
	});
});
afterEach(async () => {
	for (const vault of created.splice(0)) await vault.lock();
	vi.useRealTimers();
});

test('setup refuses master passwords shorter than 12 or with score < 3', async () => {
	const vault = store();
	await expect(vault.setup('short1!')).rejects.toThrow('WEAK_PASSWORD');
	// 12+ characters, but trivially guessable.
	await expect(vault.setup('passwordpassword')).rejects.toThrow(
		'WEAK_PASSWORD'
	);
	// The user's own email counts as a guessable input.
	await expect(vault.setup('ann-a@b.c-ann')).rejects.toThrow('WEAK_PASSWORD');
	expect(crypto.setupAccount).not.toHaveBeenCalled();
});

test('setup calls setupAccount then POST keys and shows 8 recovery codes once', async () => {
	const vault = store();
	await vault.setup(STRONG);
	expect(crypto.setupAccount).toHaveBeenCalledWith('u1', 1, STRONG);
	expect(keys.createMyKeys).toHaveBeenCalledOnce();
	expect(vault.status).toBe('unlocked');
	expect(vault.recoveryCodes).toHaveLength(8);
	vault.acknowledgeCodes();
	expect(vault.recoveryCodes).toEqual([]);
});

test('setup on 409 K-EX releases the handle, shows no codes and moves to locked', async () => {
	const vault = store();
	keys.createMyKeys.mockRejectedValue(apiError('K-EX', 409));
	await vault.setup(STRONG);
	expect(crypto.releaseKey).toHaveBeenCalledWith(5);
	expect(vault.recoveryCodes).toEqual([]);
	expect(vault.status).toBe('locked');
});

test('unlock maps DECRYPT_FAILED and KEY_MISMATCH to distinct errors without retrying', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(
		stored([
			{
				id: 'w1',
				type: 'password',
				label: null,
				usedAt: null,
				...wrap(1),
			},
		])
	);
	crypto.unlockAccount.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await expect(vault.unlock('x')).rejects.toThrow('DECRYPT_FAILED');
	crypto.unlockAccount.mockRejectedValue(new Error('KEY_MISMATCH'));
	await expect(vault.unlock('x')).rejects.toThrow('KEY_MISMATCH');
	expect(crypto.unlockAccount).toHaveBeenCalledTimes(2);
	expect(vault.status).toBe('locked');
	crypto.unlockAccount.mockResolvedValue(3);
	await vault.unlock('x');
	expect(crypto.unlockAccount).toHaveBeenLastCalledWith(
		'u1',
		1,
		'password',
		'x',
		expect.objectContaining({ envelope: 'wv1.xc20p.a.1' }),
		new Uint8Array(32).fill(7)
	);
	expect(vault.status).toBe('unlocked');
});

test('recover tries the label-matching wrap first, rewraps the password and marks the code used', async () => {
	const vault = store();
	const rw = (
		id: string,
		label: string,
		usedAt: string | null,
		n: number
	) => ({
		id,
		type: 'recovery_code',
		label,
		usedAt,
		...wrap(n),
	});
	keys.getMyKeys.mockResolvedValue(
		stored([
			rw('r1', 'AAAA', null, 1),
			rw('r2', 'BBBB', null, 2),
			rw('r3', 'CCCC', '2026-01-01', 3),
		])
	);
	crypto.unlockAccount.mockImplementation(
		(
			_u: string,
			_k: number,
			_kind: string,
			_s: string,
			w: { envelope: string }
		) =>
			w.envelope.endsWith('.2')
				? Promise.resolve(8)
				: Promise.reject(new Error('DECRYPT_FAILED'))
	);
	crypto.rewrapPassword.mockResolvedValue(wrap(4));
	await vault.recover('bbbb-1111-2222-3333-4444-5555', STRONG);
	// Label BBBB goes first, so the first attempt already succeeds.
	expect(crypto.unlockAccount).toHaveBeenCalledOnce();
	expect(crypto.rewrapPassword).toHaveBeenCalledWith(8, 'u1', 1, STRONG);
	expect(keys.replacePasswordWrap).toHaveBeenCalledWith(wrap(4));
	expect(keys.markRecoveryUsed).toHaveBeenCalledWith('r2');
	expect(vault.status).toBe('unlocked');

	// A wrong code tries every active wrap (not the used one) and fails.
	crypto.unlockAccount
		.mockReset()
		.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await expect(vault.recover('ZZZZ-1', STRONG)).rejects.toThrow(
		'DECRYPT_FAILED'
	);
	expect(crypto.unlockAccount).toHaveBeenCalledTimes(2);
});

test('fresh page load starts locked even if keys exist', async () => {
	const vault = store();
	expect(vault.status).toBe('locked');
	keys.getMyKeys.mockResolvedValue(stored([]));
	await vault.init();
	expect(vault.status).toBe('locked');
	keys.getMyKeys.mockResolvedValue(null);
	await vault.init();
	expect(vault.status).toBe('no-keys');
});

test('change master password rewraps and PUTs the new wrap, keeps the session unlocked', async () => {
	const vault = store();
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	keys.getMyKeys.mockResolvedValue(stored([]));
	crypto.rewrapPassword.mockResolvedValue(wrap(4));
	await expect(vault.changeMasterPassword('short')).rejects.toThrow(
		'WEAK_PASSWORD'
	);
	await vault.changeMasterPassword('another horse battery staple 77!');
	expect(crypto.rewrapPassword).toHaveBeenCalledWith(
		5,
		'u1',
		1,
		'another horse battery staple 77!'
	);
	expect(keys.replacePasswordWrap).toHaveBeenCalledWith(wrap(4));
	expect(vault.status).toBe('unlocked');
	// A refused PUT (A-RA) keeps the vault unlocked too.
	keys.replacePasswordWrap.mockRejectedValue(apiError('A-RA', 403));
	await expect(
		vault.changeMasterPassword('another horse battery staple 77!')
	).rejects.toMatchObject({ code: 'A-RA' });
	expect(vault.status).toBe('unlocked');
});

test('regenerate recovery codes replaces all wraps and shows the new codes once', async () => {
	const vault = store();
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	keys.getMyKeys.mockResolvedValue(stored([]));
	crypto.newRecoveryCodes.mockResolvedValue(codes);
	await vault.regenerateRecoveryCodes();
	expect(crypto.newRecoveryCodes).toHaveBeenCalledWith(5, 'u1', 1);
	expect(keys.replaceRecoveryWraps).toHaveBeenCalledWith(
		codes.map((c) => ({ ...c.wrap, label: c.label }))
	);
	expect(vault.recoveryCodes).toEqual(codes.map((c) => c.code));
	// Nothing shown if the server refused.
	vault.acknowledgeCodes();
	keys.replaceRecoveryWraps.mockRejectedValue(apiError('A-RA', 403));
	await expect(vault.regenerateRecoveryCodes()).rejects.toMatchObject({
		code: 'A-RA',
	});
	expect(vault.recoveryCodes).toEqual([]);
});

test('setup on 409 K-EX remembers that keys exist, until unlock', async () => {
	const vault = store();
	keys.createMyKeys.mockRejectedValue(apiError('K-EX', 409));
	await vault.setup(STRONG);
	expect(vault.keysExisted).toBe(true);
	keys.getMyKeys.mockResolvedValue(
		stored([
			{
				id: 'w1',
				type: 'password',
				label: null,
				usedAt: null,
				...wrap(1),
			},
		])
	);
	crypto.unlockAccount.mockResolvedValue(3);
	await vault.unlock('x');
	expect(vault.keysExisted).toBe(false);
});

test('recover stays unlocked when only marking the code as used fails', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(
		stored([
			{
				id: 'r1',
				type: 'recovery_code',
				label: 'AAAA',
				usedAt: null,
				...wrap(1),
			},
		])
	);
	crypto.unlockAccount.mockResolvedValue(8);
	crypto.rewrapPassword.mockResolvedValue(wrap(4));
	keys.markRecoveryUsed.mockRejectedValue(new Error('boom'));
	const result = await vault.recover('AAAA-1', STRONG);
	expect(result).toEqual({ marked: false });
	expect(crypto.releaseKey).not.toHaveBeenCalled();
	expect(vault.status).toBe('unlocked');
});

test('recover normalizes the code like the core before picking the label', async () => {
	const vault = store();
	const rw = (id: string, label: string, n: number) => ({
		id,
		type: 'recovery_code',
		label,
		usedAt: null,
		...wrap(n),
	});
	keys.getMyKeys.mockResolvedValue(
		stored([rw('r2', 'BBBB', 2), rw('r1', '0A11', 1)])
	);
	crypto.unlockAccount.mockResolvedValue(8);
	crypto.rewrapPassword.mockResolvedValue(wrap(4));
	// " o-al" -> "0A1" + next char: O->0, L->1, dashes and spaces dropped.
	await vault.recover(' o-a l1-xxxx', STRONG);
	expect(crypto.unlockAccount).toHaveBeenCalledOnce();
	expect(keys.markRecoveryUsed).toHaveBeenCalledWith('r1');
});

const passwordWrap = () =>
	stored([
		{ id: 'w1', type: 'password', label: null, usedAt: null, ...wrap(1) },
	]);

test('unlock runs the possession proof before loading items', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(passwordWrap());
	crypto.unlockAccount.mockResolvedValue(3);
	await vault.unlock('x');
	expect(crypto.proveKeyPossession).toHaveBeenCalledWith(
		3,
		new Uint8Array(32).fill(1),
		new Uint8Array(32).fill(2)
	);
	expect(vaultApi.sendProof).toHaveBeenCalledWith(
		'c1',
		new Uint8Array(32).fill(9)
	);
	// Items load only through the unlocked keys, which exist after the proof.
	expect(vault.unlockedKeys()).toEqual({
		handle: 3,
		publicKey: new Uint8Array(32).fill(7),
		keyId: 1,
		dataKeyWrap: null,
	});
});

const adopted = (): StoredKeys => ({
	...passwordWrap(),
	wraps: [],
	dataKeyWrap: null,
	pending: null,
	sealed: [],
});

test('adopt opens the vault with a key unlocked elsewhere: no proof, no page auto-lock, and a lock without a page', async () => {
	vi.useFakeTimers();
	const vault = store();
	const listen = vi.spyOn(document, 'addEventListener');
	await vault.adopt(3, { ...adopted(), dataKeyWrap: 'dk' });
	expect(vault.status).toBe('unlocked');
	expect(vault.unlockedKeys()).toEqual({
		handle: 3,
		publicKey: new Uint8Array(32).fill(7),
		keyId: 1,
		dataKeyWrap: 'dk',
	});
	// The session's proof comes with the first call that needs it.
	expect(vaultApi.proofChallenge).not.toHaveBeenCalled();
	expect(listen).not.toHaveBeenCalled();
	vi.advanceTimersByTime(60 * 60_000);
	expect(crypto.lockAll).not.toHaveBeenCalled();
	// The extension's service worker has no document.
	vi.stubGlobal('document', undefined);
	try {
		await vault.lock();
	} finally {
		vi.unstubAllGlobals();
	}
	expect(vault.status).toBe('locked');
	listen.mockRestore();
});

test('lock forgets the own Sends and requests with their titles', async () => {
	const vault = store();
	await vault.adopt(3, adopted());
	const sends = useSendsStore();
	sends.sends = [{ id: 's1' } as never];
	sends.requests = [{ id: 'r1' } as never];
	sends.owned.set('s1', { title: 'WLAN' });
	await vault.lock();
	expect([sends.sends, sends.requests, [...sends.owned]]).toEqual([
		[],
		[],
		[],
	]);
});

test('adopt refuses a key that is not the account key and frees its handle', async () => {
	const vault = store();
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(8));
	await expect(vault.adopt(4, adopted())).rejects.toThrow('KEY_MISMATCH');
	expect(crypto.releaseKey).toHaveBeenCalledWith(4);
	expect(vault.status).toBe('locked');
});

test('unlockWithKey opens the vault with the account key itself: no Argon2id, but the proof', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue({ ...adopted(), dataKeyWrap: 'dk' });
	crypto.importKey.mockResolvedValue(6);
	const key = new Uint8Array(32).fill(3);
	await vault.unlockWithKey(key);
	expect(crypto.importKey).toHaveBeenCalledWith(key);
	expect(crypto.unlockAccount).not.toHaveBeenCalled();
	expect(crypto.proveKeyPossession).toHaveBeenCalledWith(
		6,
		new Uint8Array(32).fill(1),
		new Uint8Array(32).fill(2)
	);
	expect(vaultApi.sendProof).toHaveBeenCalledWith(
		'c1',
		new Uint8Array(32).fill(9)
	);
	expect(vault.status).toBe('unlocked');
	expect(vault.unlockedKeys()).toEqual({
		handle: 6,
		publicKey: new Uint8Array(32).fill(7),
		keyId: 1,
		dataKeyWrap: 'dk',
	});
});

test('unlockWithKey refuses a key that is not the account key, and a failed proof, and frees the handle', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(adopted());
	crypto.importKey.mockResolvedValue(6);
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(8));
	await expect(vault.unlockWithKey(new Uint8Array(32))).rejects.toThrow(
		'KEY_MISMATCH'
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(6);
	expect(vaultApi.proofChallenge).not.toHaveBeenCalled();
	expect(vault.status).toBe('locked');

	crypto.releaseKey.mockClear();
	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(7));
	vaultApi.sendProof.mockRejectedValue(apiError('K-PF', 403));
	await expect(vault.unlockWithKey(new Uint8Array(32))).rejects.toMatchObject(
		{ code: 'K-PF' }
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(6);
	expect(vault.status).toBe('locked');

	keys.getMyKeys.mockResolvedValue(null);
	await expect(vault.unlockWithKey(new Uint8Array(32))).rejects.toThrow(
		'K-NF'
	);
});

test('unlockWithHandle opens the vault with a handle opened elsewhere, with the proof; a foreign key is freed', async () => {
	const vault = store();
	await vault.unlockWithHandle(5, { ...adopted(), dataKeyWrap: 'dk' });
	expect(crypto.unlockAccount).not.toHaveBeenCalled();
	expect(vaultApi.sendProof).toHaveBeenCalled();
	expect(vault.status).toBe('unlocked');
	expect(vault.unlockedKeys().handle).toBe(5);
	await vault.lock();

	crypto.publicKeyOf.mockResolvedValue(new Uint8Array(32).fill(8));
	await expect(vault.unlockWithHandle(6, adopted())).rejects.toThrow(
		'KEY_MISMATCH'
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(6);
	expect(vault.status).toBe('locked');
});

test('a failed proof releases the handle and leaves the vault locked', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(passwordWrap());
	crypto.unlockAccount.mockResolvedValue(3);
	vaultApi.sendProof.mockRejectedValue(apiError('K-PF', 403));
	await expect(vault.unlock('x')).rejects.toMatchObject({ code: 'K-PF' });
	expect(crypto.releaseKey).toHaveBeenCalledWith(3);
	expect(vault.status).toBe('locked');
	expect(() => vault.unlockedKeys()).toThrow('LOCKED');
});

test("offline (the desktop app's copy answered the keys) unlocking skips the proof only where the host allows it", async () => {
	keys.getMyKeys.mockResolvedValue(passwordWrap());
	crypto.unlockAccount.mockResolvedValue(3);
	vaultApi.proofChallenge.mockRejectedValue(new TypeError('offline'));
	// The web app: a lost answer is an error as before.
	const web = store();
	await expect(web.unlock('x')).rejects.toThrow('offline');
	expect(crypto.releaseKey).toHaveBeenCalledWith(3);
	expect(web.status).toBe('locked');

	setOfflineUnlock(true);
	try {
		const desktop = store();
		await desktop.unlock('x');
		expect(desktop.status).toBe('unlocked');
		expect(desktop.unlockedKeys().handle).toBe(3);
		// Behind a proxy with the server gone: the gateway answers, as the
		// copy counts it (502, 503, 504).
		for (const status of [502, 503, 504]) {
			vaultApi.proofChallenge.mockRejectedValue(
				new ApiError(undefined, status)
			);
			const proxied = store();
			await proxied.unlock('x');
			expect(proxied.status).toBe('unlocked');
		}
		// Any other failure still locks.
		const failed = store();
		vaultApi.proofChallenge.mockRejectedValue(new ApiError(undefined, 500));
		await expect(failed.unlock('x')).rejects.toMatchObject({ status: 500 });
		expect(failed.status).toBe('locked');
		const other = store();
		vaultApi.proofChallenge.mockRejectedValue(apiError('K-PF', 403));
		await expect(other.unlock('x')).rejects.toMatchObject({ code: 'K-PF' });
		expect(other.status).toBe('locked');
	} finally {
		setOfflineUnlock(false);
	}
});

test('recover proves possession before replacing the password wrap', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(
		stored([
			{
				id: 'r1',
				type: 'recovery_code',
				label: 'AAAA',
				usedAt: null,
				...wrap(1),
			},
		])
	);
	crypto.unlockAccount.mockResolvedValue(8);
	crypto.rewrapPassword.mockResolvedValue(wrap(4));
	const order: string[] = [];
	vaultApi.sendProof.mockImplementation(async () => void order.push('proof'));
	keys.replacePasswordWrap.mockImplementation(
		async () => void order.push('replace')
	);
	keys.markRecoveryUsed.mockImplementation(
		async () => void order.push('used')
	);
	await vault.recover('AAAA-1', STRONG);
	expect(order).toEqual(['proof', 'replace', 'used']);
});

test('a K-PR answer triggers one new proof and a retry', async () => {
	const vault = store();
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	keys.getMyKeys.mockResolvedValue(stored([]));
	crypto.rewrapPassword.mockResolvedValue(wrap(4));
	vaultApi.sendProof.mockClear();
	keys.replacePasswordWrap
		.mockRejectedValueOnce(apiError('K-PR', 403))
		.mockResolvedValue(undefined);
	await vault.changeMasterPassword('another horse battery staple 77!');
	expect(vaultApi.sendProof).toHaveBeenCalledOnce();
	expect(keys.replacePasswordWrap).toHaveBeenCalledTimes(2);
});

test('a K-PR from an organisation call triggers the proof and one retry', async () => {
	const vault = store();
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	vaultApi.sendProof.mockClear();
	const call = vi
		.fn()
		.mockResolvedValueOnce({
			data: null,
			error: { code: 'K-PR', status: 403 },
		})
		.mockResolvedValue({ data: { id: 'o1' }, error: null });

	expect(await orgCall(call)).toEqual({ id: 'o1' });

	expect(vaultApi.sendProof).toHaveBeenCalledOnce();
	expect(call).toHaveBeenCalledTimes(2);
});

test('regenerate codes: lost PUT response with matching labels on reload → codes shown', async () => {
	const vault = store();
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	crypto.newRecoveryCodes.mockResolvedValue(codes);
	keys.replaceRecoveryWraps.mockRejectedValue(new TypeError('network'));
	const recovery = (label: string) => ({
		id: label,
		type: 'recovery_code',
		label,
		usedAt: null,
		...wrap(1),
	});
	keys.getMyKeys.mockResolvedValue(
		stored(codes.map((c) => recovery(c.label)))
	);
	await vault.regenerateRecoveryCodes();
	expect(vault.recoveryCodes).toEqual(codes.map((c) => c.code));

	// The server still has the old set: nothing is shown, the error stays.
	vault.acknowledgeCodes();
	keys.getMyKeys.mockResolvedValue(stored([recovery('OLD1')]));
	await expect(vault.regenerateRecoveryCodes()).rejects.toThrow('network');
	expect(vault.recoveryCodes).toEqual([]);
});

test('lock clears items, folders, metas and releases handles before status changes', async () => {
	const vault = store();
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	const items = useItemsStore();
	items.items.set('i1', {} as never);
	items.folders.push({ id: 'f', parentId: null, name: 'n', revision: 1 });
	items.metas.set('i1', {} as never);
	const seen: unknown[] = [];
	crypto.lockAll.mockImplementation(async () => {
		seen.push(
			items.items.size,
			items.folders.length,
			items.metas.size,
			vault.status
		);
	});
	await vault.lock();
	// Cleared and `lockAll` running while the status was still unlocked.
	expect(seen).toEqual([0, 0, 0, 'unlocked']);
	expect(vault.status).toBe('locked');
});

test('auto-lock activity listeners run in the capture phase', async () => {
	vi.useFakeTimers();
	const vault = store();
	localStorage.setItem('wirevault.autoLockMinutes', '2');
	await vault.setup(STRONG);
	const child = document.createElement('button');
	document.body.append(child);
	child.addEventListener('pointerdown', (e) => e.stopPropagation());
	vi.advanceTimersByTime(119_000);
	child.dispatchEvent(new Event('pointerdown', { bubbles: true }));
	vi.advanceTimersByTime(2_000);
	expect(crypto.lockAll).not.toHaveBeenCalled();
	child.remove();
});

test('without the page auto-lock (desktop), unlocking starts no idle timer and adds no listeners', async () => {
	vi.useFakeTimers();
	setPageAutoLock(false);
	try {
		const vault = store();
		const listen = vi.spyOn(document, 'addEventListener');
		keys.getMyKeys.mockResolvedValue(passwordWrap());
		crypto.unlockAccount.mockResolvedValue(3);
		await vault.unlock('x');
		expect(vault.status).toBe('unlocked');
		expect(listen).not.toHaveBeenCalledWith(
			'pointerdown',
			expect.anything(),
			true
		);
		vi.advanceTimersByTime(4 * 60 * 60_000);
		expect(crypto.lockAll).not.toHaveBeenCalled();
		listen.mockRestore();
	} finally {
		setPageAutoLock(true);
	}
});

function appState() {
	let activity = () => {};
	let state: (s: 'active' | 'background') => void = () => {};
	const off = vi.fn();
	setAppStateSource({
		onActivity: (l) => ((activity = l), off),
		onState: (l) => ((state = l), off),
	});
	return {
		activity: () => activity(),
		state: (s: 'active' | 'background') => state(s),
		off,
	};
}

test('an injected app-state source drives the idle timer without a DOM', async () => {
	vi.useFakeTimers();
	const src = appState();
	try {
		const vault = store();
		localStorage.setItem('wirevault.autoLockMinutes', '2');
		await vault.setup(STRONG);
		vi.advanceTimersByTime(119_000);
		src.activity();
		vi.advanceTimersByTime(2_000);
		expect(crypto.lockAll).not.toHaveBeenCalled();
		await vault.lock();
		expect(src.off).toHaveBeenCalledTimes(2);
	} finally {
		setAppStateSource(null);
	}
});

test('coming back after longer than the timeout locks, shorter does not; the idle timer is not what fires', async () => {
	vi.useFakeTimers();
	const src = appState();
	try {
		const vault = store();
		localStorage.setItem('wirevault.autoLockMinutes', '2');
		await vault.setup(STRONG);
		// Short stay in the background: no lock.
		src.state('background');
		vi.advanceTimersByTime(60_000);
		src.state('active');
		await vi.advanceTimersByTimeAsync(0);
		expect(crypto.lockAll).not.toHaveBeenCalled();
		// Long stay: activity at 100 s moves the idle timer to 220 s, so only
		// the background path can lock at 125 s.
		src.state('background');
		vi.advanceTimersByTime(100_000);
		src.activity();
		vi.advanceTimersByTime(25_000);
		src.state('active');
		await vi.advanceTimersByTimeAsync(0);
		expect(crypto.lockAll).toHaveBeenCalled();
	} finally {
		setAppStateSource(null);
	}
});

test('a background stay before a lock does not lock the next unlock on its first active event', async () => {
	vi.useFakeTimers();
	const src = appState();
	try {
		const vault = store();
		localStorage.setItem('wirevault.autoLockMinutes', '2');
		await vault.setup(STRONG);
		src.state('background');
		await vault.lock();
		vi.advanceTimersByTime(10 * 60_000);
		keys.getMyKeys.mockResolvedValue(passwordWrap());
		crypto.unlockAccount.mockResolvedValue(3);
		await vault.unlock('x');
		crypto.lockAll.mockClear();
		src.state('active');
		await vi.advanceTimersByTimeAsync(0);
		expect(crypto.lockAll).not.toHaveBeenCalled();
		expect(vault.status).toBe('unlocked');
	} finally {
		setAppStateSource(null);
	}
});

test('publicKeyOf failing on unlock releases the new handle', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(passwordWrap());
	crypto.unlockAccount.mockResolvedValue(3);
	crypto.publicKeyOf.mockRejectedValue(new Error('boom'));
	await expect(vault.unlock('x')).rejects.toThrow('boom');
	expect(crypto.releaseKey).toHaveBeenCalledWith(3);
	expect(vault.status).toBe('locked');
});

test('the 5 minute timer runs only while unlocked and stops on lock', async () => {
	vi.useFakeTimers();
	const vault = store();
	orgApi.listKeyRequests.mockResolvedValue([]);
	await vi.advanceTimersByTimeAsync(5 * 60_000);
	expect(orgApi.listKeyRequests).not.toHaveBeenCalled();
	keys.getMyKeys.mockResolvedValue(passwordWrap());
	crypto.unlockAccount.mockResolvedValue(3);
	await vault.unlock('x');
	await vi.advanceTimersByTimeAsync(5 * 60_000);
	expect(orgApi.listKeyRequests).toHaveBeenCalledOnce();
	await vault.lock();
	await vi.advanceTimersByTimeAsync(10 * 60_000);
	expect(orgApi.listKeyRequests).toHaveBeenCalledOnce();
});

test('lock releases membership, org and vault handles', async () => {
	const vault = store();
	keys.getMyKeys.mockResolvedValue(passwordWrap());
	crypto.unlockAccount.mockResolvedValue(3);
	await vault.unlock('x');
	const b64 = (n: number) =>
		btoa(String.fromCharCode(...new Uint8Array(32).fill(n)));
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.unwrapOrgKey.mockResolvedValue(30);
	crypto.publicKeyOf.mockImplementation(async (h: number) =>
		new Uint8Array(32).fill(h === 30 ? 4 : 3)
	);
	const orgs = useOrgsStore();
	await orgs.openChain([
		{
			id: 'o1',
			name: 'Acme',
			slug: 'acme',
			role: 'owner',
			policy: {
				adminsSeeAllVaults: true,
				recoveryEnabled: false,
				exportAllowed: true,
			},
			orgKey: {
				keyId: 1,
				publicKey: b64(4),
				stale: false,
				grant: { envelope: 'og' },
			},
			membership: {
				memberId: 'm1',
				key: {
					keyId: 1,
					publicKey: b64(3),
					privateWrap: 'mw',
					recovery: null,
					stale: false,
				},
			},
			teams: [],
			pendingKeyRequests: 0,
		},
	]);
	expect([orgs.membershipHandle('o1'), orgs.orgKeyHandle('o1')]).toEqual([
		20, 30,
	]);
	const items = useItemsStore();
	const seen: unknown[] = [];
	crypto.lockAll.mockImplementation(async () => {
		seen.push(
			orgs.membershipHandle('o1'),
			orgs.orgKeyHandle('o1'),
			orgs.orgs.length,
			items.transferContext().vaultKeys.size
		);
	});
	await vault.lock();
	// Forgotten first, then all handles (vault keys too) freed in the worker.
	expect(seen).toEqual([undefined, undefined, 0, 0]);
	expect(crypto.lockAll).toHaveBeenCalledOnce();
	// Each handle is released by `lockAll` only, not one by one.
	expect(crypto.releaseKey).not.toHaveBeenCalledWith(20);
});

// Restoring a sealed key. Handles: active account key 3, old (sealed) key 4,
// active data key 13, old data key 14. An envelope `old.*` opens only with an
// old key, `new.*` only with an active one; wraps and seals give `new.<id>`.
const ACTIVE_PK = new Uint8Array(32).fill(7);
const OLD_PK = new Uint8Array(32).fill(8);
const sealedWraps = [
	{ id: 's0', type: 'password', label: null, usedAt: null, ...wrap(0) },
	{
		id: 's1',
		type: 'recovery_code',
		label: 'AAAA',
		usedAt: null,
		...wrap(1),
	},
	{
		id: 's2',
		type: 'recovery_code',
		label: 'BBBB',
		usedAt: null,
		...wrap(2),
	},
];
const sealedKey = {
	keyId: 1,
	publicKey: OLD_PK,
	dataKeyWrap: null,
	createdAt: '2026-12-01T00:00:00Z',
	wraps: sealedWraps,
};
type Server = {
	grants: { vaultId: string; keyVersion: number; envelope: string }[];
	membershipKeys: {
		memberId: string;
		orgId: string;
		keyId: number;
		privateWrap: string;
	}[];
	folders: { id: string; name: string; deletedAt: string | null }[];
	metas: { itemId: string; data: string }[];
	sealed: object[];
};

function serverWith(over: Partial<Server> = {}) {
	const server: Server = {
		grants: [
			{ vaultId: 'v1', keyVersion: 1, envelope: 'old.v1' },
			{ vaultId: 'v2', keyVersion: 1, envelope: 'new.v2' },
		],
		membershipKeys: [
			{ memberId: 'm1', orgId: 'o1', keyId: 1, privateWrap: 'old.m1' },
		],
		folders: [
			{ id: 'f1', name: 'old.f1', deletedAt: null },
			{ id: 'f2', name: 'new.f2', deletedAt: null },
			{ id: 'f3', name: 'old.f3', deletedAt: '2026-01-01' },
		],
		metas: [{ itemId: 'i1', data: 'old.i1' }],
		sealed: [sealedKey],
		...over,
	};
	const keysOf = () => ({
		keyId: 2,
		publicKey: ACTIVE_PK,
		dataKeyWrap: 'wv1.data-2',
		wraps: [
			{
				id: 'w1',
				type: 'password',
				label: null,
				usedAt: null,
				...wrap(9),
			},
		],
		pending: null,
		sealed: server.sealed,
	});
	keys.getMyKeys.mockImplementation(async () => keysOf());
	keys.getEnvelopes.mockImplementation(async () => ({
		grants: server.grants.map((g) => ({ ...g })),
		membershipKeys: server.membershipKeys.map((m) => ({ ...m })),
	}));
	vaultApi.sync.mockImplementation(async () => ({
		vaults: [],
		items: [],
		orgs: [],
		folders: server.folders.map((f) => ({
			...f,
			parentId: null,
			revision: 1,
		})),
		metas: server.metas.map((m) => ({ ...m, revision: 1 })),
		orgMetas: [],
	}));
	// The server applies a batch like `mergeSealed`.
	keys.mergeSealed.mockImplementation(
		async (_keyId: number, batch: Omit<Server, 'sealed'>) => {
			for (const g of batch.grants)
				server.grants.find((x) => x.vaultId === g.vaultId)!.envelope =
					g.envelope;
			for (const m of batch.membershipKeys)
				server.membershipKeys.find(
					(x) => x.memberId === m.memberId
				)!.privateWrap = m.privateWrap;
			for (const f of batch.folders)
				server.folders.find((x) => x.id === f.id)!.name = f.name;
			for (const m of batch.metas)
				server.metas.find((x) => x.itemId === m.itemId)!.data = m.data;
		}
	);
	keys.deleteSealed.mockImplementation(async () => {
		server.sealed = [];
	});
	return server;
}

function oldAndNew() {
	const opens = (old: boolean, envelope: string, handle: number) =>
		envelope.startsWith(old ? 'old.' : 'new.')
			? Promise.resolve(handle)
			: Promise.reject(new Error('DECRYPT_FAILED'));
	crypto.unlockAccount.mockResolvedValue(3);
	crypto.unwrapUserDataKey.mockResolvedValue(13);
	crypto.deriveUserDataKey.mockResolvedValue(14);
	crypto.unwrapVaultKey.mockImplementation(
		async (account: number, envelope: string) =>
			opens(account === 4, envelope, account === 4 ? 40 : 30)
	);
	crypto.wrapVaultKey.mockImplementation(
		async (_k: number, _to: Uint8Array, vaultId: string) => `new.${vaultId}`
	);
	crypto.unwrapMembershipKey.mockImplementation(
		async (account: number, envelope: string) =>
			opens(account === 4, envelope, account === 4 ? 41 : 31)
	);
	crypto.wrapMembershipKey.mockResolvedValue('new.m1');
	crypto.openUserData.mockImplementation(
		async (
			dataKey: number,
			_kind: string,
			_u: string,
			id: string,
			envelope: string
		) => opens(dataKey === 14, envelope, 0).then(() => ({ id }))
	);
	crypto.sealUserData.mockImplementation(
		async (_k: number, _kind: string, _u: string, id: string) => `new.${id}`
	);
	crypto.releaseKey.mockResolvedValue(undefined);
}

async function unlockedWithSealed() {
	const vault = store();
	const load = vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	await vault.unlock('new password');
	expect(vault.sealed).toHaveLength(1);
	return { vault, load };
}

const restoredBatch = {
	grants: [{ vaultId: 'v1', keyVersion: 1, envelope: 'new.v1' }],
	membershipKeys: [{ memberId: 'm1', keyId: 1, privateWrap: 'new.m1' }],
	folders: [{ id: 'f1', name: 'new.f1', revision: 1 }],
	metas: [{ itemId: 'i1', data: 'new.i1', revision: 1 }],
	sends: [],
	requests: [],
};

test('restore with an old recovery code re-wraps grants and membership keys, reseals folders and metas, then deletes the sealed key', async () => {
	oldAndNew();
	const server = serverWith();
	crypto.openSealedAccount.mockImplementation(
		async (_u, _k, kind: string, _s, w: { envelope: string }) => {
			if (kind === 'recovery_code' && w.envelope.endsWith('.2')) return 4;
			throw new Error('DECRYPT_FAILED');
		}
	);
	const { vault, load } = await unlockedWithSealed();
	await vault.restoreSealed(1, ' bbbb-1111-2222-3333-4444-5555 ');

	// A code-shaped secret opens only the code wrap whose label matches,
	// with the sealed key's own id and public key; no password run.
	expect(crypto.openSealedAccount).toHaveBeenCalledOnce();
	expect(crypto.openSealedAccount).toHaveBeenLastCalledWith(
		'u1',
		1,
		'recovery_code',
		'bbbb-1111-2222-3333-4444-5555',
		expect.objectContaining({ id: 's2' }),
		OLD_PK
	);
	// The active data key comes from its wrap, the old one is derived.
	expect(crypto.unwrapUserDataKey).toHaveBeenCalledWith(
		3,
		'wv1.data-2',
		'u1',
		2
	);
	expect(crypto.deriveUserDataKey).toHaveBeenCalledWith(4);
	// Only to the verified active public key.
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(40, ACTIVE_PK, 'v1', 1);
	expect(crypto.wrapMembershipKey).toHaveBeenCalledWith(
		41,
		ACTIVE_PK,
		'u1',
		'o1',
		1
	);
	expect(crypto.sealUserData).toHaveBeenCalledWith(13, 'folder', 'u1', 'f1', {
		id: 'f1',
	});
	expect(keys.mergeSealed).toHaveBeenCalledOnce();
	expect(keys.mergeSealed).toHaveBeenCalledWith(1, restoredBatch);
	expect(keys.deleteSealed).toHaveBeenCalledWith(1);
	// The server marks only the active key's codes; the sealed key is gone.
	expect(keys.markRecoveryUsed).not.toHaveBeenCalled();
	expect(server.grants.map((g) => g.envelope)).toEqual(['new.v1', 'new.v2']);
	expect(vault.sealed).toEqual([]);
	expect(load).toHaveBeenCalled();
	// Every handle of the restore is freed, the active account key is not.
	const freed = crypto.releaseKey.mock.calls.map((c) => c[0] as number);
	expect(freed).toEqual(expect.arrayContaining([4, 13, 14, 40, 41, 30]));
	expect(freed).not.toContain(3);
	expect(vault.status).toBe('unlocked');
});

test('restore reseals the pins of own emergency contacts with the active data key, so they keep matching', async () => {
	oldAndNew();
	serverWith();
	crypto.openSealedAccount.mockResolvedValue(4);
	emergencyApi.getEmergency.mockResolvedValue({
		contacts: [
			{ id: 'c1', state: 'ready', ownerPin: 'old.pin1' },
			// Sealed with the active data key already, ended, or none.
			{ id: 'c2', state: 'granted', ownerPin: 'new.pin2' },
			{ id: 'c3', state: 'revoked', ownerPin: 'old.pin3' },
			{ id: 'c4', state: 'invited', ownerPin: null },
		],
		trusted: [],
	});
	const { vault } = await unlockedWithSealed();
	await vault.restoreSealed(1, 'old password');
	expect(crypto.sealUserData).toHaveBeenCalledWith(
		13,
		'emergency-pin',
		'u1',
		'c1',
		{ id: 'c1' }
	);
	expect(emergencyApi.putPin).toHaveBeenCalledOnce();
	expect(emergencyApi.putPin).toHaveBeenCalledWith('c1', 'new.c1');
	// Before the sealed key goes.
	expect(emergencyApi.putPin.mock.invocationCallOrder[0]).toBeLessThan(
		keys.deleteSealed.mock.invocationCallOrder[0]
	);
});

test('restore reseals Send titles, request labels and request keys with the active data key', async () => {
	oldAndNew();
	serverWith();
	crypto.openSealedAccount.mockResolvedValue(4);
	const opens = (dataKey: number, envelope: string) =>
		envelope.startsWith(dataKey === 14 ? 'old.' : 'new.')
			? Promise.resolve(dataKey === 14 ? 70 : 71)
			: Promise.reject(new Error('DECRYPT_FAILED'));
	crypto.openSendOwnerMeta.mockImplementation(
		async (dataKey: number, envelope: string) =>
			opens(dataKey, envelope).then(() => new Uint8Array([1]))
	);
	crypto.sealSendOwnerMeta.mockImplementation(
		async (_k: number, id: string) => `new.meta.${id}`
	);
	crypto.openSendRequestKey.mockImplementation(
		async (dataKey: number, envelope: string) => opens(dataKey, envelope)
	);
	crypto.sealSendRequestKey.mockImplementation(
		async (_k: number, _key: number, id: string) => `new.key.${id}`
	);
	sendApi.listSends.mockResolvedValue([
		{ id: 's1', ownerMeta: 'old.s1' },
		{ id: 's2', ownerMeta: 'new.s2' },
		{ id: 's3', ownerMeta: null },
	]);
	sendApi.listRequests.mockResolvedValue([
		{ id: 'r1', privateKey: 'old.r1', ownerMeta: 'old.l1' },
		{ id: 'r2', privateKey: 'old.r2', ownerMeta: null },
		{ id: 'r3', privateKey: 'new.r3', ownerMeta: 'new.l3' },
	]);
	const { vault } = await unlockedWithSealed();
	await vault.restoreSealed(1, 'old password');
	expect(keys.mergeSealed).toHaveBeenCalledWith(
		1,
		expect.objectContaining({
			sends: [{ id: 's1', ownerMeta: 'new.meta.s1' }],
			requests: [
				{
					id: 'r1',
					privateKey: 'new.key.r1',
					ownerMeta: 'new.meta.r1',
				},
				{ id: 'r2', privateKey: 'new.key.r2', ownerMeta: null },
			],
		})
	);
	expect(crypto.sealSendRequestKey).toHaveBeenCalledWith(13, 70, 'r1');
	const freed = crypto.releaseKey.mock.calls.map((c) => c[0] as number);
	expect(freed).toEqual(expect.arrayContaining([70, 71]));
});

test('restore with the old master password works the same; a wrong secret changes nothing', async () => {
	oldAndNew();
	serverWith();
	crypto.openSealedAccount.mockImplementation(
		async (_u, _k, kind: string, secret: string) => {
			if (kind === 'password' && secret === 'old password') return 4;
			throw new Error('DECRYPT_FAILED');
		}
	);
	const { vault } = await unlockedWithSealed();

	await expect(vault.restoreSealed(1, 'wrong')).rejects.toThrow(
		'WRONG_SECRET'
	);
	// Not code-shaped: only the password wrap was tried.
	expect(crypto.openSealedAccount).toHaveBeenCalledOnce();
	expect(crypto.openSealedAccount.mock.calls[0][2]).toBe('password');
	// A code-shaped secret whose code wrap does not open tries the password.
	crypto.openSealedAccount.mockClear();
	await expect(
		vault.restoreSealed(1, 'AAAA-1111-2222-3333-4444-5555')
	).rejects.toThrow('WRONG_SECRET');
	expect(
		crypto.openSealedAccount.mock.calls.map((c) => c[2] as string)
	).toEqual(['recovery_code', 'password']);
	expect(keys.getEnvelopes).not.toHaveBeenCalled();
	expect(keys.mergeSealed).not.toHaveBeenCalled();
	expect(keys.deleteSealed).not.toHaveBeenCalled();
	expect(vault.sealed).toHaveLength(1);

	crypto.openSealedAccount.mockClear();
	await vault.restoreSealed(1, 'old password');
	expect(crypto.openSealedAccount).toHaveBeenCalledOnce();
	expect(keys.mergeSealed).toHaveBeenCalledWith(1, restoredBatch);
	expect(keys.deleteSealed).toHaveBeenCalledWith(1);
	expect(crypto.releaseKey).toHaveBeenCalledWith(4);
	expect(vault.sealed).toEqual([]);
});

test('a restore that meets a change made meanwhile (S-CF) collects once more; a second one is reported', async () => {
	oldAndNew();
	const server = serverWith();
	crypto.openSealedAccount.mockResolvedValue(4);
	const conflict = new ApiError('S-CF', 409);
	// Another device renamed the folder after this one read it.
	keys.mergeSealed.mockImplementationOnce(async () => {
		server.folders[0].name = 'new.f1-other';
		throw conflict;
	});
	const { vault } = await unlockedWithSealed();

	await vault.restoreSealed(1, 'old password');
	expect(keys.getEnvelopes).toHaveBeenCalledTimes(2);
	expect(vaultApi.sync).toHaveBeenCalledTimes(2);
	// The second run leaves the folder the active key opens alone.
	expect(keys.mergeSealed).toHaveBeenLastCalledWith(1, {
		...restoredBatch,
		folders: [],
	});
	expect(server.folders[0].name).toBe('new.f1-other');
	expect(keys.deleteSealed).toHaveBeenCalledWith(1);

	// Two conflicts in a row: reported, the sealed key stays.
	server.sealed = [sealedKey];
	keys.mergeSealed.mockReset().mockRejectedValue(conflict);
	keys.deleteSealed.mockClear();
	server.grants[0].envelope = 'old.v1';
	await expect(vault.restoreSealed(1, 'old password')).rejects.toBe(conflict);
	expect(keys.mergeSealed).toHaveBeenCalledTimes(2);
	expect(keys.deleteSealed).not.toHaveBeenCalled();
});

test('an interrupted restore resumes and only sends what is still locked', async () => {
	oldAndNew();
	// 300 grants and 250 metas: two batches, 500 and 50 entries.
	const server = serverWith({
		grants: Array.from({ length: 300 }, (_, i) => ({
			vaultId: `v${i}`,
			keyVersion: 1,
			envelope: `old.v${i}`,
		})),
		membershipKeys: [],
		folders: [],
		metas: Array.from({ length: 250 }, (_, i) => ({
			itemId: `i${i}`,
			data: `old.i${i}`,
		})),
	});
	crypto.openSealedAccount.mockResolvedValue(4);
	const merge = keys.mergeSealed.getMockImplementation()!;
	keys.mergeSealed
		.mockImplementationOnce(merge)
		.mockRejectedValueOnce(new TypeError('Failed to fetch'));
	const { vault } = await unlockedWithSealed();

	await expect(vault.restoreSealed(1, 'old password')).rejects.toThrow(
		'Failed to fetch'
	);
	const [first, second] = keys.mergeSealed.mock.calls.map(
		(c) => c[1] as Omit<Server, 'sealed'>
	);
	const size = (b: Omit<Server, 'sealed'>) =>
		b.grants.length +
		b.membershipKeys.length +
		b.folders.length +
		b.metas.length;
	expect(size(first)).toBe(500);
	expect(size(second)).toBe(50);
	expect(keys.deleteSealed).not.toHaveBeenCalled();
	expect(vault.sealed).toHaveLength(1);
	// The handles are freed after the failure too.
	expect(crypto.releaseKey).toHaveBeenCalledWith(4);
	expect(crypto.releaseKey).toHaveBeenCalledWith(14);

	keys.mergeSealed.mockClear();
	await vault.restoreSealed(1, 'old password');
	expect(keys.mergeSealed).toHaveBeenCalledOnce();
	expect(keys.mergeSealed).toHaveBeenCalledWith(1, {
		grants: [],
		membershipKeys: [],
		folders: [],
		metas: second.metas,
		sends: [],
		requests: [],
	});
	expect(server.metas.every((m) => m.data.startsWith('new.'))).toBe(true);
	expect(server.grants.every((g) => g.envelope.startsWith('new.'))).toBe(
		true
	);
	expect(keys.deleteSealed).toHaveBeenCalledWith(1);
	expect(vault.sealed).toEqual([]);
});

test('giving up the last sealed key deletes the locked private vaults with their items first, then the key; afterwards the account key renews', async () => {
	oldAndNew();
	// v1 is the private vault only the sealed key opens.
	const server = serverWith({ membershipKeys: [] });
	vaultApi.deleteVault.mockImplementation(async (id: string) => {
		server.grants = server.grants.filter((g) => g.vaultId !== id);
	});
	const { vault, load } = await unlockedWithSealed();
	// The private data vault (templates, collections) goes with it.
	useItemsStore().locked = [
		{ id: 'v1', revision: 4, items: 2 },
		{ id: 'd1', revision: 2, items: 1, data: true },
	];
	await vault.dropSealed(1);
	expect(vaultApi.deleteVault.mock.calls).toEqual([
		['v1', 4, true],
		['d1', 2, true],
	]);
	expect(keys.deleteSealed).toHaveBeenCalledWith(1);
	expect(vaultApi.deleteVault.mock.invocationCallOrder[0]).toBeLessThan(
		keys.deleteSealed.mock.invocationCallOrder[0]
	);
	expect(vault.sealed).toEqual([]);
	// The reload makes a new private vault if none is left.
	expect(load).toHaveBeenCalled();
	expect(crypto.openSealedAccount).not.toHaveBeenCalled();

	// Nothing left that only the old key opens: the rotation goes through.
	crypto.openSealedAccount.mockResolvedValue(6);
	crypto.setupNextAccount.mockResolvedValue({
		publicKey: new Uint8Array(32).fill(11),
		password: wrap(9),
		recovery: codes,
		keyHandle: 5,
	});
	crypto.wrapUserDataKey.mockResolvedValue('wv1.xc20p.data.3');
	keys.getEnvelopes.mockImplementation(async () => ({
		grants: server.grants.map((g) => ({ ...g })),
		membershipKeys: [],
	}));
	keys.rotate.mockResolvedValue(undefined);
	await vault.rotateAccountKey('new password');
	expect(keys.rotate).toHaveBeenCalledOnce();
	expect(keys.rotate.mock.calls[0][0]).toMatchObject({
		grants: [{ vaultId: 'v2', keyVersion: 1 }],
	});
});

test('a retry of giving up after A-RA skips the vaults already deleted; with another sealed key left no vault is deleted', async () => {
	oldAndNew();
	serverWith({ sealed: [sealedKey] });
	const { vault } = await unlockedWithSealed();
	useItemsStore().locked = [{ id: 'v1', revision: 4, items: 2 }];
	keys.deleteSealed.mockRejectedValueOnce(apiError('A-RA', 403));
	await expect(vault.dropSealed(1)).rejects.toThrow('A-RA');
	vaultApi.deleteVault.mockRejectedValueOnce(apiError('VA-NF', 404));
	await vault.dropSealed(1);
	expect(vaultApi.deleteVault).toHaveBeenCalledTimes(2);
	expect(keys.deleteSealed).toHaveBeenCalledTimes(2);
	expect(vault.sealed).toEqual([]);

	vaultApi.deleteVault.mockClear();
	keys.deleteSealed.mockClear();
	vault.sealed = [
		{ ...sealedKey, keyId: 0, wraps: [] },
		{ ...sealedKey, keyId: 1, wraps: [] },
	];
	useItemsStore().locked = [{ id: 'v1', revision: 4, items: 2 }];
	await vault.dropSealed(1);
	expect(vaultApi.deleteVault).not.toHaveBeenCalled();
	expect(keys.deleteSealed).toHaveBeenCalledWith(1);
});

test('giving up the last sealed key checks for a fresh session first: a stale one (A-RA) deletes no vault', async () => {
	oldAndNew();
	serverWith({ sealed: [sealedKey] });
	const { vault } = await unlockedWithSealed();
	useItemsStore().locked = [{ id: 'v1', revision: 4, items: 2 }];
	sessionAge.ms = 30 * 60 * 1000;
	try {
		await expect(vault.dropSealed(1)).rejects.toMatchObject({
			code: 'A-RA',
		});
	} finally {
		sessionAge.ms = 0;
	}
	expect(vaultApi.deleteVault).not.toHaveBeenCalled();
	expect(keys.deleteSealed).not.toHaveBeenCalled();
});

test('the session age is measured with the server clock: a slow client clock does not hide an old session, a fast one does not block a fresh one, a failed lookup is not A-RA', async () => {
	oldAndNew();
	serverWith({ sealed: [sealedKey] });
	const { vault } = await unlockedWithSealed();
	useItemsStore().locked = [{ id: 'v1', revision: 4, items: 2 }];
	vi.useFakeTimers({ toFake: ['Date'] });
	try {
		// Client clock 3 minutes behind, session 11 minutes old (server clock).
		sessionAge.ms = 11 * 60 * 1000;
		sessionAge.serverDate = new Date(
			Date.now() + 3 * 60 * 1000
		).toUTCString();
		await expect(vault.dropSealed(1)).rejects.toMatchObject({
			code: 'A-RA',
		});
		expect(vaultApi.deleteVault).not.toHaveBeenCalled();

		// Client clock 10 minutes ahead of a fresh session.
		sessionAge.ms = 1000;
		sessionAge.serverDate = new Date(
			Date.now() - 10 * 60 * 1000
		).toUTCString();
		await vault.dropSealed(1);
		expect(vaultApi.deleteVault).toHaveBeenCalledOnce();

		// A failed lookup keeps its own error and deletes nothing.
		vaultApi.deleteVault.mockClear();
		vault.sealed = [{ ...sealedKey, keyId: 1, wraps: [] }];
		sessionAge.serverDate = undefined;
		sessionAge.failure = new TypeError('network');
		await expect(vault.dropSealed(1)).rejects.toThrow('network');
		expect(vaultApi.deleteVault).not.toHaveBeenCalled();
	} finally {
		vi.useRealTimers();
		sessionAge.ms = 0;
		sessionAge.failure = null;
		sessionAge.serverDate = undefined;
	}
});

test('a lock mid-restore or a failure other than "does not open" keeps the sealed key', async () => {
	oldAndNew();
	const server = serverWith();
	crypto.openSealedAccount.mockResolvedValue(4);
	const { vault } = await unlockedWithSealed();

	// A freed handle (or any worker error) is not "locked for this key".
	crypto.wrapVaultKey.mockRejectedValueOnce(new Error('UNKNOWN_KEY_HANDLE'));
	await expect(vault.restoreSealed(1, 'old password')).rejects.toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
	expect(keys.mergeSealed).not.toHaveBeenCalled();
	expect(keys.deleteSealed).not.toHaveBeenCalled();

	// Locked while collecting (idle timer, hidden tab, K-PF elsewhere).
	crypto.sealUserData.mockImplementationOnce(async () => {
		await vault.lock();
		return 'new.f1';
	});
	await expect(vault.restoreSealed(1, 'old password')).rejects.toThrow(
		'LOCKED'
	);
	expect(keys.mergeSealed).not.toHaveBeenCalled();
	expect(keys.deleteSealed).not.toHaveBeenCalled();
	expect(server.sealed).toHaveLength(1);
	expect(crypto.releaseKey).toHaveBeenCalledWith(4);
});

test('KEY_MISMATCH on opening the sealed key stops before anything is collected', async () => {
	oldAndNew();
	serverWith();
	crypto.openSealedAccount.mockRejectedValue(new Error('KEY_MISMATCH'));
	const { vault } = await unlockedWithSealed();
	await expect(vault.restoreSealed(1, 'old password')).rejects.toThrow(
		'KEY_MISMATCH'
	);
	expect(keys.getEnvelopes).not.toHaveBeenCalled();
	expect(vaultApi.sync).not.toHaveBeenCalled();
	expect(keys.mergeSealed).not.toHaveBeenCalled();
	expect(keys.deleteSealed).not.toHaveBeenCalled();
	expect(vault.sealed).toHaveLength(1);
});

test('a sealed entry that is not older than the active key is neither shown nor restored', async () => {
	oldAndNew();
	const server = serverWith();
	const vault = store();
	vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	server.sealed = [
		{ ...sealedKey, keyId: 2 },
		{ ...sealedKey, keyId: 1, publicKey: ACTIVE_PK },
	];
	await vault.unlock('new password');
	expect(vault.sealed).toEqual([]);
	for (const keyId of [2, 1])
		await expect(
			vault.restoreSealed(keyId, 'old password')
		).rejects.toThrow('SEALED_KEY_INVALID');
	expect(crypto.openSealedAccount).not.toHaveBeenCalled();
});

// Rotating the account key. Handles: active account key 3 (key id 1,
// ACTIVE_PK, derived data key 14), the check of the master password 6, the
// new account key 5 (NEXT_PK). Envelopes `old.*` open only with key 3.
const NEXT_PK = new Uint8Array(32).fill(5);
function rotationWorld(over: object = {}) {
	const keysOf = {
		keyId: 1,
		publicKey: ACTIVE_PK,
		dataKeyWrap: null,
		wraps: [
			{
				id: 'w1',
				type: 'password',
				label: null,
				usedAt: null,
				...wrap(1),
			},
		],
		pending: null,
		sealed: [],
		...over,
	};
	keys.getMyKeys.mockResolvedValue(keysOf);
	crypto.unlockAccount.mockResolvedValue(3);
	crypto.openSealedAccount.mockResolvedValue(6);
	crypto.setupNextAccount.mockResolvedValue({
		publicKey: NEXT_PK,
		password: wrap(9),
		recovery: codes,
		keyHandle: 5,
	});
	crypto.deriveUserDataKey.mockResolvedValue(14);
	crypto.wrapUserDataKey.mockResolvedValue('wv1.xc20p.data.2');
	keys.getEnvelopes.mockResolvedValue({
		grants: [
			{ vaultId: 'v1', keyVersion: 1, envelope: 'old.v1.1' },
			{ vaultId: 'v1', keyVersion: 2, envelope: 'old.v1.2' },
			{ vaultId: 'v2', keyVersion: 1, envelope: 'old.v2.1' },
		],
		membershipKeys: [
			{ memberId: 'm1', orgId: 'o1', keyId: 3, privateWrap: 'old.m1' },
		],
	});
	let next = 40;
	crypto.unwrapVaultKey.mockImplementation(
		async (account: number, envelope: string) => {
			if (account !== 3 || !envelope.startsWith('old.'))
				throw new Error('DECRYPT_FAILED');
			return ++next;
		}
	);
	crypto.unwrapMembershipKey.mockImplementation(async (account: number) => {
		if (account !== 3) throw new Error('DECRYPT_FAILED');
		return ++next;
	});
	crypto.wrapVaultKey.mockImplementation(
		async (_k: number, to: Uint8Array, vaultId: string, v: number) =>
			`new.${vaultId}.${v}.${to[0]}`
	);
	crypto.wrapMembershipKey.mockImplementation(
		async (_k: number, to: Uint8Array) => `new.m1.${to[0]}`
	);
	crypto.releaseKey.mockResolvedValue(undefined);
	keys.rotate.mockResolvedValue(undefined);
}

async function unlockedForRotation() {
	const vault = store();
	const load = vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	await vault.unlock(STRONG);
	return { vault, load };
}

test('an account key rotation uploads the emergency wraps the server dropped right away, from and for the new key', async () => {
	rotationWorld();
	const { vault } = await unlockedForRotation();
	const contact = {
		id: 'c1',
		kind: 'takeover',
		state: 'ready',
		stale: true,
		ownerPin: 'wv1.xc20p.pin',
		grantee: {
			userId: 'u2',
			name: 'Bo',
			email: 'b@c.d',
			key: { keyId: 4, publicKey: btoa('\x08'.repeat(32)) },
		},
	};
	emergencyApi.getEmergency.mockResolvedValue({
		contacts: [contact],
		trusted: [],
	});
	// The owner confirmed this key before (the data key stays the same).
	vi.spyOn(useItemsStore(), 'userDataKey').mockReturnValue(14);
	crypto.openUserData.mockResolvedValue(contact.grantee.key);
	crypto.wrapEmergencyAccountKey.mockResolvedValue('wv1.x25519a-xc20p.e');
	await vault.rotateAccountKey(STRONG);
	// The new account key (handle 5, key id 2) to the person's listed key.
	expect(crypto.wrapEmergencyAccountKey).toHaveBeenCalledWith(
		5,
		new Uint8Array(32).fill(8),
		'c1',
		2
	);
	expect(emergencyApi.putWraps).toHaveBeenCalledWith('c1', {
		granteeKeyId: 4,
		account: { envelope: 'wv1.x25519a-xc20p.e' },
	});
	// Read again after the upload.
	expect(emergencyApi.getEmergency).toHaveBeenCalledTimes(2);
});

test('rotating the account key re-wraps every own grant and membership key, wraps the old data key, sends one rotate and shows new codes', async () => {
	rotationWorld();
	const { vault, load } = await unlockedForRotation();
	await vault.rotateAccountKey(STRONG);

	// The master password is checked against the active wrap, next to the
	// open key, and the check handle is freed.
	expect(crypto.openSealedAccount).toHaveBeenCalledWith(
		'u1',
		1,
		'password',
		STRONG,
		expect.objectContaining({ id: 'w1' }),
		ACTIVE_PK
	);
	expect(crypto.releaseKey).toHaveBeenCalledWith(6);
	expect(crypto.setupNextAccount).toHaveBeenCalledWith('u1', 2, STRONG);
	// The current (derived) data key, sealed under the new key.
	expect(crypto.deriveUserDataKey).toHaveBeenCalledWith(3);
	expect(crypto.wrapUserDataKey).toHaveBeenCalledWith(14, 5, 'u1', 2);
	expect(keys.rotate).toHaveBeenCalledOnce();
	expect(keys.rotate).toHaveBeenCalledWith({
		keyId: 2,
		publicKey: NEXT_PK,
		password: wrap(9),
		recovery: codes.map((c) => ({ ...c.wrap, label: c.label })),
		dataKeyWrap: 'wv1.xc20p.data.2',
		grants: [
			{ vaultId: 'v1', keyVersion: 1, envelope: 'new.v1.1.5' },
			{ vaultId: 'v1', keyVersion: 2, envelope: 'new.v1.2.5' },
			{ vaultId: 'v2', keyVersion: 1, envelope: 'new.v2.1.5' },
		],
		membershipKeys: [{ memberId: 'm1', keyId: 3, privateWrap: 'new.m1.5' }],
	});
	expect(crypto.unwrapMembershipKey).toHaveBeenCalledWith(
		3,
		'old.m1',
		'u1',
		'o1',
		3
	);
	expect(crypto.wrapMembershipKey).toHaveBeenCalledWith(
		expect.any(Number),
		NEXT_PK,
		'u1',
		'o1',
		3
	);
	// The new key is the open one now; the old one and every opened key are
	// freed, and the eight new codes are shown once.
	expect(vault.unlockedKeys()).toEqual({
		handle: 5,
		publicKey: NEXT_PK,
		keyId: 2,
		dataKeyWrap: 'wv1.xc20p.data.2',
	});
	const freed = crypto.releaseKey.mock.calls.map((c) => c[0] as number);
	expect(freed).toEqual(expect.arrayContaining([3, 14, 41, 42, 43, 44]));
	expect(freed).not.toContain(5);
	expect(vault.recoveryCodes).toEqual(codes.map((c) => c.code));
	expect(vault.status).toBe('unlocked');
	expect(load).toHaveBeenCalledOnce();
	// The server dropped every proof: the new key proves at once, before
	// the reload.
	expect(crypto.proveKeyPossession).toHaveBeenLastCalledWith(
		5,
		expect.any(Uint8Array),
		expect.any(Uint8Array)
	);
	expect(
		crypto.proveKeyPossession.mock.invocationCallOrder.at(-1)
	).toBeLessThan(load.mock.invocationCallOrder[0]);

	// A wrapped data key is unwrapped with its own key id first.
	vi.clearAllMocks();
	rotationWorld({ keyId: 4, dataKeyWrap: 'wv1.xc20p.data.4' });
	crypto.unwrapUserDataKey.mockResolvedValue(15);
	const other = await unlockedForRotation();
	await other.vault.rotateAccountKey(STRONG);
	expect(crypto.unwrapUserDataKey).toHaveBeenCalledWith(
		3,
		'wv1.xc20p.data.4',
		'u1',
		4
	);
	expect(crypto.wrapUserDataKey).toHaveBeenCalledWith(15, 5, 'u1', 5);
});

test('account key rotation waits for a pending or sealed key and a running engine, and checks the master password against the open key first', async () => {
	rotationWorld();
	const { vault } = await unlockedForRotation();
	const base = (await keys.getMyKeys()) as object;
	keys.getMyKeys.mockResolvedValue({
		...base,
		pending: { keyId: 2, publicKey: 'x', createdAt: '2026-12-10' },
	});
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow('K-PEND');
	keys.getMyKeys.mockResolvedValue({
		...base,
		sealed: [{ ...sealedKey, keyId: 0 }],
	});
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow('K-SEAL');
	// The server names another public key at the same id.
	keys.getMyKeys.mockResolvedValue({ ...base, publicKey: NEXT_PK });
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow('K-VER');
	rotationWorld();
	crypto.openSealedAccount.mockRejectedValue(new Error('DECRYPT_FAILED'));
	await expect(vault.rotateAccountKey('wrong')).rejects.toThrow(
		'WRONG_PASSWORD'
	);
	// Checked against the key open here, not one the server names.
	expect(crypto.openSealedAccount).toHaveBeenLastCalledWith(
		'u1',
		1,
		'password',
		'wrong',
		expect.objectContaining({ id: 'w1' }),
		ACTIVE_PK
	);
	// A rotation engine pass could wrap a membership key to the open key.
	rotationWorld();
	const rotation = useRotationStore();
	rotation.running = true;
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow(
		'ROTATION_BUSY'
	);
	rotation.running = false;
	expect(crypto.setupNextAccount).not.toHaveBeenCalled();
	expect(keys.rotate).not.toHaveBeenCalled();
	expect(vault.unlockedKeys().handle).toBe(3);

	// While it runs, the engine starts no step.
	const seen: boolean[] = [];
	keys.rotate.mockImplementation(async () => {
		seen.push(vault.accountRotating);
	});
	await vault.rotateAccountKey(STRONG);
	expect(seen).toEqual([true]);
	expect(vault.accountRotating).toBe(false);
});

test('a failed rotate keeps the old key usable and releases the new handle', async () => {
	rotationWorld();
	const { vault } = await unlockedForRotation();
	keys.rotate.mockRejectedValue(apiError('K-SET', 409));
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow('K-SET');
	expect(crypto.releaseKey).toHaveBeenCalledWith(5);
	expect(crypto.releaseKey).not.toHaveBeenCalledWith(3);
	expect(vault.unlockedKeys()).toEqual({
		handle: 3,
		publicKey: ACTIVE_PK,
		keyId: 1,
		dataKeyWrap: null,
	});
	expect(vault.recoveryCodes).toEqual([]);
	expect(vault.status).toBe('unlocked');
	// A clear refusal needs no look at the server's key.
	expect(keys.getMyKeys).toHaveBeenCalledTimes(2);

	// A failure before the call (an envelope that does not open) as well,
	// and it is not a wrong password.
	crypto.releaseKey.mockClear();
	keys.rotate.mockClear();
	keys.getEnvelopes.mockResolvedValue({
		grants: [{ vaultId: 'v9', keyVersion: 1, envelope: 'bad' }],
		membershipKeys: [],
	});
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow(
		'ROTATE_UNREADABLE'
	);
	expect(keys.rotate).not.toHaveBeenCalled();
	expect(crypto.releaseKey).toHaveBeenCalledWith(5);
	expect(vault.unlockedKeys().handle).toBe(3);
});

test('an unknown rotate outcome adopts the new key if the server holds it, and locks otherwise', async () => {
	// A lost answer (network error), and the server took the new key: it is
	// the open one and its codes are shown.
	rotationWorld();
	let { vault } = await unlockedForRotation();
	const before = (await keys.getMyKeys()) as object;
	const took = { ...before, keyId: 2, publicKey: NEXT_PK };
	keys.rotate.mockRejectedValue(new TypeError('network'));
	keys.getMyKeys.mockResolvedValueOnce(before).mockResolvedValue(took);
	await vault.rotateAccountKey(STRONG);
	expect(vault.unlockedKeys().handle).toBe(5);
	expect(vault.recoveryCodes).toHaveLength(8);

	// A proxy's 502 after the commit: the same look at the server's key.
	rotationWorld();
	({ vault } = await unlockedForRotation());
	keys.rotate.mockRejectedValue(apiError('HTTP 502', 502));
	keys.getMyKeys.mockResolvedValueOnce(before).mockResolvedValue(took);
	await vault.rotateAccountKey(STRONG);
	expect(vault.unlockedKeys().handle).toBe(5);
	expect(vault.recoveryCodes).toHaveLength(8);

	// A lost answer and no look succeeds (or it still shows the old key):
	// locked, with a note to unlock again and make new codes.
	vi.useFakeTimers({ toFake: ['setTimeout'] });
	rotationWorld();
	({ vault } = await unlockedForRotation());
	keys.rotate.mockRejectedValue(new TypeError('network'));
	keys.getMyKeys
		.mockResolvedValueOnce(before)
		.mockRejectedValueOnce(new TypeError('network'))
		.mockResolvedValue(before);
	const calls = keys.getMyKeys.mock.calls.length;
	const failing = expect(vault.rotateAccountKey(STRONG)).rejects.toThrow(
		'ROTATE_UNKNOWN'
	);
	await vi.advanceTimersByTimeAsync(5_000);
	await failing;
	// The check before, then three looks.
	expect(keys.getMyKeys.mock.calls.length - calls).toBe(4);
	expect(vault.status).toBe('locked');
	expect(vault.rotateUnknown).toBe(true);
	expect(vault.recoveryCodes).toEqual([]);
	vi.useRealTimers();

	// The new key took, but its proof fails: its codes are shown and the
	// tab locks with the note.
	rotationWorld();
	({ vault } = await unlockedForRotation());
	vaultApi.sendProof.mockRejectedValueOnce(new TypeError('network'));
	await expect(vault.rotateAccountKey(STRONG)).rejects.toThrow(
		'ROTATE_UNKNOWN'
	);
	expect(vault.recoveryCodes).toHaveLength(8);
	expect(vault.status).toBe('locked');
	expect(vault.rotateUnknown).toBe(true);

	// Locked and unlocked again (with the old key) during the call: the
	// server took the new key, so its codes are shown and the tab locks.
	rotationWorld();
	({ vault } = await unlockedForRotation());
	keys.rotate.mockImplementation(async () => {
		await vault.lock();
		crypto.unlockAccount.mockResolvedValue(7);
		await vault.unlock(STRONG);
	});
	await vault.rotateAccountKey(STRONG);
	expect(vault.recoveryCodes).toHaveLength(8);
	expect(vault.status).toBe('locked');
	expect(crypto.releaseKey).toHaveBeenCalledWith(5);
});

test('a tab that shares the session but still holds the old key gets K-PR, fails the new proof with K-PF and locks with the key-changed note', async () => {
	rotationWorld();
	const { vault } = await unlockedForRotation();
	// Another tab rotated: this session's proof is gone, and the old key
	// no longer proves.
	vaultApi.sendProof.mockRejectedValue(apiError('K-PF', 403));
	const write = vi.fn().mockRejectedValue(apiError('K-PR', 403));
	await expect(vault.withProof(write)).rejects.toThrow('K-PF');
	expect(write).toHaveBeenCalledOnce();
	expect(crypto.proveKeyPossession).toHaveBeenLastCalledWith(
		3,
		expect.any(Uint8Array),
		expect.any(Uint8Array)
	);
	expect(vault.status).toBe('locked');
	expect(vault.keyChanged).toBe(true);
});
