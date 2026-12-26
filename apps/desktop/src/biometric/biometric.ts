import { reactive, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { getMyKeys, type StoredKeys } from '@wirevault/client/lib/keysApi';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { accountKey } from '../ipc/extension';
import { onDisconnect, session, type Account } from '../session';

/// Unlocking with Windows Hello, the WebView's side. Rust keeps the account
/// key sealed under a key from the Hello signature, per account
/// (`src-tauri/src/biometric/`); here it is switched on (after the master
/// password), used on the unlock page, and switched off when it no longer
/// fits: a changed master password or account key, the disconnect, or
/// Rust's three failed unseals.

/// What the unlock page says after a Hello unlock did not work: `changed`
/// (password or key changed, Hello is off), `removed` (off after three
/// failures or without its Hello key), `broken` (the stored wrap did not
/// read; Rust deleted it, Hello can be set up anew), `failed`.
export type Notice = 'changed' | 'removed' | 'broken' | 'failed';

export const biometric = reactive({
	// Windows with Hello; off elsewhere, and the option is not shown.
	available: false,
	// A wrap exists for the connected account.
	enabled: false,
	notice: null as Notice | null,
});

const account = (): Account | null =>
	session.server && session.userId
		? { server: session.server, userId: session.userId }
		: null;

/// The account's key id and password wrap: either changes with a new master
/// password, a recovery or a renewed account key, and the wrap goes.
export async function stampOf(keys: StoredKeys) {
	const password = keys.wraps.find((w) => w.type === 'password');
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(`${keys.keyId}\n${password?.envelope ?? ''}`)
	);
	return b64url(new Uint8Array(digest));
}

const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');

const fromB64url = (text: string) =>
	Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
		c.charCodeAt(0)
	);

async function refresh() {
	const current = account();
	biometric.enabled =
		!!current &&
		biometric.available &&
		(await invoke<boolean>('biometric_status', { ...current }).catch(
			() => false
		));
}

/// Deletes the wrap and the Hello key of `target` (the connected account by
/// default).
export async function disableBiometric(target = account()) {
	if (!target) return;
	await invoke('biometric_disable', { ...target });
	if (target.server === session.server && target.userId === session.userId)
		biometric.enabled = false;
}

/// Only unlocked, after the master password: the key is derived from it and
/// checked against the account (DECRYPT_FAILED for a wrong one), without
/// unlocking the open vault again; then Rust creates the Hello key, signs,
/// seals the account key and stores it. Rejects with `canceled` when the
/// user closes the Hello prompt.
export async function enableBiometric(masterPassword: string) {
	const current = account();
	const vault = useVaultStore();
	if (!current || vault.status !== 'unlocked') throw new Error('LOCKED');
	const keys = await getMyKeys();
	const wrap = keys?.wraps.find((w) => w.type === 'password');
	if (!keys || !wrap) throw new Error('K-NF');
	// Not `unlockAccount`: the worker keeps one account handle and would
	// free the open vault's for it.
	const checked = await cryptoApi.openSealedAccount(
		current.userId,
		keys.keyId,
		'password',
		masterPassword,
		wrap,
		keys.publicKey
	);
	await cryptoApi.releaseKey(checked);
	await invoke('biometric_enable', {
		...current,
		stamp: await stampOf(keys),
		accountKey: await accountKey(),
	});
	biometric.enabled = true;
	biometric.notice = null;
}

/// The unlock page's button: Hello prompt, Rust unseals, then
/// `vault.unlockWithKey`. `true` once unlocked; otherwise the notice says
/// why (nothing for a canceled prompt).
export async function unlockWithHello() {
	const current = account();
	if (!current) return false;
	biometric.notice = null;
	const keys = await getMyKeys();
	if (!keys) throw new Error('K-NF');
	let encoded: string;
	try {
		encoded = await invoke<string>('biometric_unlock', {
			...current,
			stamp: await stampOf(keys),
		});
	} catch (error) {
		const code = String(error);
		if (code === 'canceled') return false;
		const gone = ['changed', 'removed', 'broken'];
		if (gone.includes(code) || code === 'none') biometric.enabled = false;
		biometric.notice = gone.includes(code) ? (code as Notice) : 'failed';
		return false;
	}
	const key = fromB64url(encoded);
	try {
		await useVaultStore().unlockWithKey(key);
		return true;
	} catch (error) {
		// The key the wrap held is no longer the account's.
		const code = (error as Error).message;
		if (code === 'KEY_MISMATCH' || code === 'K-PF') {
			await disableBiometric(current).catch(() => {});
			biometric.notice = 'changed';
		} else biometric.notice = 'failed';
		return false;
	} finally {
		key.fill(0);
	}
}

/// At start: whether Hello is there, the account's state on every change,
/// the disconnect hook, and a renewed account key seen while unlocked.
export async function startBiometric() {
	biometric.available = await invoke<boolean>('biometric_available').catch(
		() => false
	);
	onDisconnect('Windows Hello', async (gone, switching) => {
		// Another account connected: this one's wrap waits for its return.
		if (switching) return;
		await invoke('biometric_disable', { ...gone });
	});
	watch(
		() => [session.server, session.userId],
		() => {
			biometric.notice = null;
			void refresh();
		},
		{ immediate: true }
	);
	// The proof failed with K-PF: the account key was renewed elsewhere.
	watch(
		() => useVaultStore().keyChanged,
		(changed) => {
			if (changed && biometric.enabled)
				void disableBiometric().catch(() => {});
		}
	);
}
