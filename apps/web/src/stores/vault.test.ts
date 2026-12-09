import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';

const crypto = vi.hoisted(() => ({
	setupAccount: vi.fn(),
	unlockAccount: vi.fn(),
	rewrapPassword: vi.fn(),
	releaseKey: vi.fn(),
	lockAll: vi.fn(),
}));
const keys = vi.hoisted(() => ({
	getMyKeys: vi.fn(),
	createMyKeys: vi.fn(),
	replacePasswordWrap: vi.fn(),
	markRecoveryUsed: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/keysApi', () => keys);
vi.mock('../lib/authClient', () => ({
	authClient: {
		getSession: () =>
			Promise.resolve({ data: { user: { id: 'u1', email: 'a@b.c' } } }),
		signOut: vi.fn(),
	},
}));

import { createAppRouter } from '../router';
import { useSessionStore } from './session';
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
