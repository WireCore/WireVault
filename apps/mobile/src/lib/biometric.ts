import { kvItem } from '@wirevault/client';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { errorCode } from '@wirevault/client/lib/errors';
import { getMyKeys, type StoredKeys } from '@wirevault/client/lib/keysApi';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { getRandomValues } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { reactive } from 'vue';
import { accountOf, onAccountGone, type Account } from './connection';
import { createNativeBackend } from './nativeCrypto';

/// Unlocking with the fingerprint (M-Biometrie, M-Entsperren). A random
/// device secret of 32 bytes lives in the system's key store, encrypted
/// with a Keystore key that only a fingerprint opens
/// (expo-secure-store `requireAuthentication`: `setUserAuthenticationRequired`
/// and BiometricPrompt with a CryptoObject; a new fingerprint invalidates the
/// key). The Rust core seals the account key under that secret
/// (`sealBiometric`); the envelope stays in the local database. Unlocking:
/// fingerprint → secret → `openBiometric`, checked against the account's
/// public key, then the session's proof. The account key itself never
/// reaches JavaScript.

/// What the unlock screen says after a fingerprint unlock did not work:
/// `changed` (master password or account key changed, or a new fingerprint
/// was added: it is off), `failed`.
export type Notice = 'changed' | 'failed';

export const biometric = reactive({
	// A fingerprint is set up on the phone.
	available: false,
	// The connected account has a sealed key on this phone.
	enabled: false,
	notice: null as Notice | null,
});

const SECRET = 'wirevault.biometric';
type Sealed = { envelope: string; stamp: string };
const sealedOf = (account: Account) =>
	kvItem<Sealed>(`biometric ${account.server} ${account.userId}`);

const secretOptions = (prompt: string): SecureStore.SecureStoreOptions => ({
	requireAuthentication: true,
	authenticationPrompt: prompt,
	keychainService: SECRET,
	keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
});

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/// The account's key id and password wrap: either changes with a new master
/// password, a recovery or a renewed account key, and the seal goes.
export async function stampOf(keys: StoredKeys) {
	const password = keys.wraps.find((w) => w.type === 'password');
	const text = `${keys.keyId}\n${password?.envelope ?? ''}`;
	return b64(
		await createNativeBackend()<Uint8Array>({
			type: 'sha256',
			args: [new TextEncoder().encode(text)],
		})
	);
}

/// Whether the phone has a fingerprint and the account a sealed key.
export async function refreshBiometric() {
	const account = accountOf();
	biometric.available = SecureStore.canUseBiometricAuthentication();
	biometric.enabled =
		!!account &&
		!!(await sealedOf(account)
			.getValue()
			.catch(() => null));
}

/// Deletes the seal and the device secret (of `account`, by default the
/// connected one).
export async function disableBiometric(account = accountOf()) {
	biometric.enabled = false;
	await SecureStore.deleteItemAsync(SECRET, { keychainService: SECRET });
	if (account) await sealedOf(account).removeValue();
}

/// Only unlocked: seals the open account key under a new device secret,
/// which goes into the key store behind the fingerprint (the prompt shows
/// here already). Rejects when the prompt is closed.
export async function enableBiometric(prompt: string) {
	const account = accountOf();
	const vault = useVaultStore();
	if (!account || vault.status !== 'unlocked') throw new Error('LOCKED');
	const keys = await getMyKeys();
	if (!keys) throw new Error('K-NF');
	const secret = getRandomValues(new Uint8Array(32));
	try {
		const envelope = await cryptoApi.sealBiometric(
			vault.unlockedKeys().handle,
			secret,
			account.server,
			account.userId
		);
		await SecureStore.setItemAsync(
			SECRET,
			b64(secret),
			secretOptions(prompt)
		);
		await sealedOf(account).setValue({
			envelope,
			stamp: await stampOf(keys),
		});
	} finally {
		secret.fill(0);
	}
	biometric.enabled = true;
	biometric.notice = null;
}

// Errors that say the seal no longer fits the account: off it goes.
const STALE = new Set(['KEY_MISMATCH', 'DECRYPT_FAILED', 'K-PF']);
const stale = (error: unknown) =>
	STALE.has(errorCode(error) ?? (error as Error | undefined)?.message ?? '');

/// The unlock screen's button: fingerprint, then the core opens the sealed
/// key and the vault unlocks. `true` once unlocked; otherwise the notice
/// says why (nothing for a closed prompt).
export async function unlockWithBiometric(prompt: string) {
	const account = accountOf();
	const sealed = account && (await sealedOf(account).getValue());
	if (!account || !sealed) {
		biometric.enabled = false;
		return false;
	}
	biometric.notice = null;
	const keys = await getMyKeys();
	if (!keys) throw new Error('K-NF');
	if (sealed.stamp !== (await stampOf(keys))) return off(account);
	let text: string | null;
	try {
		text = await SecureStore.getItemAsync(SECRET, secretOptions(prompt));
	} catch (error) {
		if (/cancel/i.test((error as Error).message)) return false;
		biometric.notice = 'failed';
		return false;
	}
	// The Keystore key is gone or invalidated (a new fingerprint).
	if (!text) return off(account);
	const secret = fromB64(text);
	let handle: number;
	try {
		handle = await cryptoApi.openBiometric(
			sealed.envelope,
			secret,
			account.server,
			account.userId,
			keys.publicKey
		);
	} catch (error) {
		if (stale(error)) return off(account);
		biometric.notice = 'failed';
		return false;
	} finally {
		secret.fill(0);
	}
	try {
		await useVaultStore().unlockWithHandle(handle, keys);
		return true;
	} catch (error) {
		if (stale(error)) return off(account);
		biometric.notice = 'failed';
		return false;
	}
}

async function off(account: Account) {
	await disableBiometric(account).catch(() => {});
	biometric.notice = 'changed';
	return false;
}

// M-Biometrie comes once after a master password unlock, until it was
// answered (local, goes with the account).
const ASKED = 'wirevault.biometricAsked';

export const shouldOfferBiometric = () =>
	biometric.available &&
	!biometric.enabled &&
	localStorage.getItem(ASKED) !== '1';

export const markBiometricAsked = () => localStorage.setItem(ASKED, '1');

/// At start: the account's state, and the cleanup when the account goes.
/// The unlock screen asks again (a fingerprint may have been set up
/// meanwhile).
export function startBiometric() {
	onAccountGone((account) => disableBiometric(account));
	return refreshBiometric();
}
