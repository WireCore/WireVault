import { watch } from 'vue';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { useVaultStore } from '@wirevault/client/stores/vault';

// A reload keeps the vault open: the leaving page hands the account key to a
// service worker (public/handover.js), which holds it in memory for a few
// seconds, and the next page of the same tab picks it up once. Without service
// workers, or if the browser ended it early, the master password is asked for.

// Names the handover in `sessionStorage`, which belongs to this tab; the key
// itself is never stored.
const TOKEN = 'wirevault.handover';
const ANSWER_MS = 1000;

/// Hands the open key over whenever this page goes away.
export function startHandover(reload = () => location.reload()) {
	// Back from the browser's cache, this page may be older than a lock in this
	// tab: it starts again and hands nothing over, so the vault opens only with
	// a key that the tab's last page left. Also without service workers.
	let restored = false;
	window.addEventListener('pageshow', (event) => {
		if (!event.persisted) return;
		restored = true;
		reload();
	});
	if (!('serviceWorker' in navigator)) return;
	let worker: ServiceWorkerRegistration | undefined;
	void navigator.serviceWorker
		.register('/handover.js')
		.then(() => navigator.serviceWorker.ready)
		.then((registration) => (worker = registration))
		.catch(() => {});

	const vault = useVaultStore();
	// `pagehide` cannot wait for the crypto worker: the bytes are ready before.
	let open: { handle: number; key: Uint8Array } | undefined;
	watch(
		() => vault.status,
		async (status) => {
			open?.key.fill(0);
			open = undefined;
			if (status !== 'unlocked') return;
			const { handle } = vault.unlockedKeys();
			const key = await cryptoApi
				.exportKey(handle)
				.catch(() => undefined);
			if (key && isOpen(handle)) open = { handle, key };
		},
		{ immediate: true }
	);
	// Not while locking, nor with a key that a rotation has replaced.
	function isOpen(handle: number) {
		return (
			vault.status === 'unlocked' &&
			attempt(() => vault.unlockedKeys().handle) === handle
		);
	}

	window.addEventListener('pagehide', () => {
		if (restored || !open || !isOpen(open.handle)) return;
		if (!worker?.active) return;
		const token = crypto.randomUUID();
		sessionStorage.setItem(TOKEN, token);
		worker.active.postMessage({ token, key: open.key });
	});
}

function attempt<T>(read: () => T) {
	try {
		return read();
	} catch {
		return undefined;
	}
}

/// Opens the vault with the key this tab's last page left, if there is one.
export async function resume() {
	const token = sessionStorage.getItem(TOKEN);
	if (!token) return;
	sessionStorage.removeItem(TOKEN);
	const worker = (await navigator.serviceWorker?.getRegistration())?.active;
	if (!worker) return;
	const key = await new Promise<Uint8Array | undefined>((resolve) => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = (event: MessageEvent<Uint8Array | undefined>) =>
			resolve(event.data);
		setTimeout(() => resolve(undefined), ANSWER_MS);
		worker.postMessage({ token }, [port2]);
	});
	if (!key) return;
	try {
		// Checked against the account's public key, so another account's key
		// opens nothing.
		await useVaultStore().unlockWithKey(key);
	} catch {
		// The master password opens it.
	} finally {
		key.fill(0);
	}
}
