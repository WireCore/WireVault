import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';

const crypto = vi.hoisted(() => ({
	setupAccount: vi.fn(),
	unlockAccount: vi.fn(),
	rewrapPassword: vi.fn(),
	newRecoveryCodes: vi.fn(),
	releaseKey: vi.fn(),
	lockAll: vi.fn(),
	publicKeyOf: vi.fn(),
	proveKeyPossession: vi.fn(),
	unwrapMembershipKey: vi.fn(),
	unwrapOrgKey: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({ listKeyRequests: vi.fn() }));
const vaultApi = vi.hoisted(() => ({
	proofChallenge: vi.fn(),
	sendProof: vi.fn(),
}));
const keys = vi.hoisted(() => ({
	getMyKeys: vi.fn(),
	createMyKeys: vi.fn(),
	replacePasswordWrap: vi.fn(),
	replaceRecoveryWraps: vi.fn(),
	markRecoveryUsed: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/keysApi', () => keys);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/authClient', () => ({
	authClient: {
		getSession: () =>
			Promise.resolve({ data: { user: { id: 'u1', email: 'a@b.c' } } }),
		signOut: vi.fn(),
	},
}));

import { orgCall } from '../lib/orgAuth';
import { createAppRouter } from '../router';
import { useSessionStore } from './session';
import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';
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

test('auto-lock calls lockAll after the configured idle time and routes to /unlock', async () => {
	vi.useFakeTimers();
	vi.stubGlobal(
		'fetch',
		vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({ registration: 'invite', mail: false })
				)
			)
		)
	);
	const vault = store();
	const router = createAppRouter(createMemoryHistory());
	localStorage.setItem('wirevault.autoLockMinutes', '2');
	await vault.setup(STRONG);
	vault.acknowledgeCodes();
	keys.getMyKeys.mockResolvedValue(stored([]));
	await router.push('/');
	vi.advanceTimersByTime(60_000);
	document.dispatchEvent(new Event('pointerdown'));
	vi.advanceTimersByTime(119_000);
	expect(crypto.lockAll).not.toHaveBeenCalled();
	vi.advanceTimersByTime(2_000);
	expect(crypto.lockAll).toHaveBeenCalledOnce();
	expect(vault.status).toBe('locked');
	await vi.waitFor(() =>
		expect(router.currentRoute.value.name).toBe('unlock')
	);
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
	});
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
			policy: { adminsSeeAllVaults: true, recoveryEnabled: false },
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
