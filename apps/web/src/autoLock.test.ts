import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory } from 'vue-router';

// The vault store's auto-lock together with the web router (the client
// package has no router).

const crypto = vi.hoisted(() => ({
	setupAccount: vi.fn(),
	setupNextAccount: vi.fn(),
	wrapUserDataKey: vi.fn(),
	unlockAccount: vi.fn(),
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
}));
const orgApi = vi.hoisted(() => ({ listKeyRequests: vi.fn() }));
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
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('@wirevault/client/lib/keysApi', () => keys);
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('@wirevault/client/lib/orgApi', () => orgApi);
vi.mock('./lib/authClient', () => ({
	authClient: {
		getSession: () =>
			Promise.resolve({
				data: {
					user: { id: 'u1', email: 'a@b.c' },
					session: { createdAt: new Date().toISOString() },
				},
			}),
		signOut: vi.fn(),
	},
}));

import { createAppRouter } from './router';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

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
