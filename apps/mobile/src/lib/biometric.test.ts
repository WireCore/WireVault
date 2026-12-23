import { createHash } from 'node:crypto';
import { setKeyValueStore } from '@wirevault/client/lib/storage';
import type { StoredKeys } from '@wirevault/client/lib/keysApi';
import { beforeEach, expect, test, vi } from 'vitest';
import {
	biometric,
	disableBiometric,
	enableBiometric,
	sameBoot,
	notePasswordUnlock,
	refreshBiometric,
	markBiometricAsked,
	shouldOfferBiometric,
	stampOf,
	startBiometric,
	unlockWithBiometric,
} from './biometric';
import { connection, resetForTests } from './connection';
import { keyValueStore, localStorageShim } from './storage';

// The key store behind the fingerprint: `finger` is what the prompt does.
type Store = {
	values: Map<string, string>;
	finger: 'ok' | 'cancel' | 'invalidated';
	prompts: number;
	options: object[];
};
const store = vi.hoisted((): Store => ({
	values: new Map(),
	finger: 'ok',
	prompts: 0,
	options: [],
}));
vi.mock('expo-secure-store', () => ({
	WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 6,
	canUseBiometricAuthentication: () => true,
	getItemAsync: async (
		key: string,
		options: { requireAuthentication?: boolean }
	) => {
		store.options.push(options);
		if (options.requireAuthentication) {
			store.prompts++;
			if (store.finger === 'cancel')
				throw new Error('User canceled the authentication');
			// A new fingerprint invalidated the Keystore key.
			if (store.finger === 'invalidated') return null;
		}
		return store.values.get(key) ?? null;
	},
	setItemAsync: async (
		key: string,
		value: string,
		options: { requireAuthentication?: boolean }
	) => {
		store.options.push(options);
		if (options.requireAuthentication) store.prompts++;
		if (store.finger === 'cancel')
			throw new Error('User canceled the authentication');
		store.values.set(key, value);
	},
	deleteItemAsync: async (key: string) => void store.values.delete(key),
}));
vi.mock('expo-crypto', () => ({
	getRandomValues: (bytes: Uint8Array) => bytes.fill(5),
}));
// The phone's boot id (modules/device): changes with a restart.
const boot = vi.hoisted((): { id: string | null } => ({ id: 'count:7' }));
vi.mock('../../modules/device', () => ({
	device: { bootId: () => boot.id },
}));
vi.mock('./nativeCrypto', () => ({
	createNativeBackend:
		() =>
		async ({ args }: { args: [Uint8Array] }) =>
			new Uint8Array(createHash('sha256').update(args[0]).digest()),
}));
const crypto = vi.hoisted(() => ({
	sealBiometric: vi.fn(),
	openBiometric: vi.fn(),
	secrets: [] as Uint8Array[],
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
const keys = vi.hoisted(() => ({ current: null as StoredKeys | null }));
vi.mock('@wirevault/client/lib/keysApi', () => ({
	getMyKeys: async () => keys.current,
}));
const vault = vi.hoisted(() => ({
	status: 'unlocked',
	unlockedKeys: () => ({ handle: 4 }),
	unlockWithHandle: vi.fn(),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => vault,
}));

const storedKeys = (keyId: number, envelope: string): StoredKeys => ({
	keyId,
	publicKey: new Uint8Array(32).fill(7),
	dataKeyWrap: null,
	wraps: [
		{
			id: 'w1',
			type: 'password',
			label: null,
			usedAt: null,
			envelope,
			kdfSalt: new Uint8Array(16),
			kdfParams: { m: 1, t: 1, p: 1 },
		},
	],
	pending: null,
	sealed: [],
});
const SEALED = 'biometric https://vault.example u1';

beforeEach(async () => {
	globalThis.localStorage = localStorageShim as unknown as Storage;
	setKeyValueStore(keyValueStore);
	for (const key of await keyValueStore.keys(''))
		await keyValueStore.delete(key);
	resetForTests();
	Object.assign(connection, {
		state: 'connected',
		server: 'https://vault.example',
		userId: 'u1',
	});
	Object.assign(biometric, {
		available: false,
		enabled: false,
		notice: null,
		restarted: false,
	});
	boot.id = 'count:7';
	Object.assign(store, { finger: 'ok', prompts: 0, options: [] });
	store.values.clear();
	keys.current = storedKeys(1, 'wv1.argon.one');
	vault.status = 'unlocked';
	vault.unlockWithHandle.mockReset();
	crypto.secrets = [];
	crypto.sealBiometric
		.mockReset()
		.mockImplementation(async (_h: number, secret: Uint8Array) => {
			crypto.secrets.push(secret);
			return 'sealed-envelope';
		});
	crypto.openBiometric
		.mockReset()
		.mockImplementation(async (_e: string, secret: Uint8Array) => {
			crypto.secrets.push(new Uint8Array(secret));
			return 9;
		});
});

test('the stamp changes with a new password wrap or a new account key', async () => {
	const one = await stampOf(storedKeys(1, 'wv1.argon.one'));
	expect(await stampOf(storedKeys(1, 'wv1.argon.one'))).toBe(one);
	expect(await stampOf(storedKeys(1, 'wv1.argon.two'))).not.toBe(one);
	expect(await stampOf(storedKeys(2, 'wv1.argon.one'))).not.toBe(one);
});

test('switching it on seals the open key under a 32-byte secret behind the fingerprint', async () => {
	await enableBiometric('Mit Fingerabdruck entsperren');
	expect(crypto.sealBiometric).toHaveBeenCalledWith(
		4,
		expect.any(Uint8Array),
		'https://vault.example',
		'u1'
	);
	// The secret went to the key store and was wiped from memory after.
	expect(crypto.secrets[0]).toEqual(new Uint8Array(32));
	expect(store.values.get('wirevault.biometric')).toBe(
		Buffer.from(new Uint8Array(32).fill(5)).toString('base64')
	);
	expect(store.options.at(-1)).toMatchObject({
		requireAuthentication: true,
		authenticationPrompt: 'Mit Fingerabdruck entsperren',
	});
	expect(JSON.parse((await keyValueStore.get(SEALED)) as string)).toEqual({
		envelope: 'sealed-envelope',
		stamp: await stampOf(keys.current!),
		boot: 'count:7',
	});
	expect(biometric.enabled).toBe(true);
});

test('it can only be switched on unlocked, and a closed prompt stores nothing', async () => {
	vault.status = 'locked';
	await expect(enableBiometric('p')).rejects.toThrow('LOCKED');
	vault.status = 'unlocked';
	store.finger = 'cancel';
	await expect(enableBiometric('p')).rejects.toThrow(/cancel/);
	expect(await keyValueStore.get(SEALED)).toBeUndefined();
	expect(biometric.enabled).toBe(false);
});

test('the fingerprint opens the sealed key in the core and unlocks with its handle', async () => {
	await enableBiometric('p');
	vault.status = 'locked';
	store.prompts = 0;
	expect(await unlockWithBiometric('Mit Fingerabdruck entsperren')).toBe(
		true
	);
	expect(store.prompts).toBe(1);
	expect(crypto.openBiometric).toHaveBeenCalledWith(
		'sealed-envelope',
		expect.any(Uint8Array),
		'https://vault.example',
		'u1',
		keys.current!.publicKey
	);
	expect(crypto.secrets[1]).toEqual(new Uint8Array(32).fill(5));
	expect(vault.unlockWithHandle).toHaveBeenCalledWith(9, keys.current);
	expect(biometric.notice).toBeNull();
});

test('a closed prompt leaves it on and says nothing', async () => {
	await enableBiometric('p');
	store.finger = 'cancel';
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(biometric).toMatchObject({ enabled: true, notice: null });
	expect(vault.unlockWithHandle).not.toHaveBeenCalled();
});

test('a new fingerprint (invalidated key) switches it off: the master password again', async () => {
	await enableBiometric('p');
	store.finger = 'invalidated';
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(biometric).toMatchObject({ enabled: false, notice: 'changed' });
	expect(store.values.has('wirevault.biometric')).toBe(false);
	expect(await keyValueStore.get(SEALED)).toBeUndefined();
	expect(crypto.openBiometric).not.toHaveBeenCalled();
});

test('a changed master password switches it off before any prompt', async () => {
	await enableBiometric('p');
	store.prompts = 0;
	keys.current = storedKeys(1, 'wv1.argon.new');
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(store.prompts).toBe(0);
	expect(biometric).toMatchObject({ enabled: false, notice: 'changed' });
});

test('a seal that no longer opens the account key fails closed and goes', async () => {
	await enableBiometric('p');
	crypto.openBiometric.mockRejectedValue(new Error('KEY_MISMATCH'));
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(biometric).toMatchObject({ enabled: false, notice: 'changed' });
	expect(vault.unlockWithHandle).not.toHaveBeenCalled();

	await enableBiometric('p');
	crypto.openBiometric.mockResolvedValue(9);
	vault.unlockWithHandle.mockRejectedValue(new Error('NETWORK'));
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(biometric).toMatchObject({ enabled: true, notice: 'failed' });
});

test('switched off or the account gone: secret and seal are deleted', async () => {
	await startBiometric();
	expect(biometric.available).toBe(true);
	await enableBiometric('p');
	await disableBiometric();
	expect(store.values.size).toBe(0);
	expect(await keyValueStore.get(SEALED)).toBeUndefined();
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(store.prompts).toBe(1);
});

test('M-Biometrie is offered after the master password until it was answered', async () => {
	localStorage.removeItem('wirevault.biometricAsked');
	biometric.available = true;
	expect(shouldOfferBiometric()).toBe(true);
	markBiometricAsked();
	expect(shouldOfferBiometric()).toBe(false);
	localStorage.removeItem('wirevault.biometricAsked');
	biometric.enabled = true;
	expect(shouldOfferBiometric()).toBe(false);
});

test('after a restart of the phone only the master password opens, once; then the fingerprint again', async () => {
	await enableBiometric('p');
	store.prompts = 0;
	boot.id = 'count:8';
	await refreshBiometric();
	expect(biometric).toMatchObject({ enabled: true, restarted: true });
	expect(await unlockWithBiometric('p')).toBe(false);
	// No prompt, and it stays on: no "changed" notice.
	expect(store.prompts).toBe(0);
	expect(biometric).toMatchObject({ enabled: true, notice: null });
	expect(vault.unlockWithHandle).not.toHaveBeenCalled();

	await notePasswordUnlock();
	expect(biometric.restarted).toBe(false);
	const sealed = JSON.parse((await keyValueStore.get(SEALED)) as string) as {
		boot: string;
	};
	expect(sealed.boot).toBe('count:8');
	expect(await unlockWithBiometric('p')).toBe(true);
	expect(store.prompts).toBe(1);
});

test('boot ids: unknown on either side is never the same boot; boot times match within a minute', () => {
	expect(sameBoot(null, null)).toBe(false);
	expect(sameBoot(undefined, 'count:7')).toBe(false);
	expect(sameBoot('count:7', null)).toBe(false);
	expect(sameBoot('count:7', 'count:7')).toBe(true);
	expect(sameBoot('count:7', 'count:8')).toBe(false);
	expect(sameBoot('time:1000000', 'time:1030000')).toBe(true);
	expect(sameBoot('time:1000000', 'time:940000')).toBe(true);
	expect(sameBoot('time:1000000', 'time:1060001')).toBe(false);
	expect(sameBoot('count:7', 'time:1000000')).toBe(false);
	// Records of the first version stored the bare boot count.
	expect(sameBoot('7', 'count:7')).toBe(false);
});

test('no boot id now: the fingerprint is neither offered nor used, the master password stays needed', async () => {
	await enableBiometric('p');
	store.prompts = 0;
	boot.id = null;
	await refreshBiometric();
	expect(biometric).toMatchObject({ available: false, restarted: true });
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(store.prompts).toBe(0);
	await notePasswordUnlock();
	expect(biometric.restarted).toBe(true);
	await expect(enableBiometric('p')).rejects.toThrow('NO_BOOT_ID');
});

test('a seal without a boot id (unknown when it was made) asks for the master password once', async () => {
	await enableBiometric('p');
	await keyValueStore.set(
		SEALED,
		JSON.stringify({
			...(JSON.parse(
				(await keyValueStore.get(SEALED)) as string
			) as object),
			boot: null,
		})
	);
	store.prompts = 0;
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(store.prompts).toBe(0);
	await notePasswordUnlock();
	expect(await unlockWithBiometric('p')).toBe(true);
});

test('a boot time that moved by less than a minute is the same boot; more is a restart', async () => {
	boot.id = 'time:5000000';
	await enableBiometric('p');
	boot.id = 'time:5040000';
	expect(await unlockWithBiometric('p')).toBe(true);
	vault.unlockWithHandle.mockClear();
	boot.id = 'time:5070000';
	expect(await unlockWithBiometric('p')).toBe(false);
	expect(vault.unlockWithHandle).not.toHaveBeenCalled();
});
