import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AppHost } from '@web/host';
import { useVaultStore } from '@wirevault/client/stores/vault';
import HelloUnlock from './biometric/HelloUnlock.vue';
import { disconnect } from './session';

/// Locks as the web app's lock button does; the keys go even if the worker
/// fails.
export async function lockVault() {
	const vault = useVaultStore();
	try {
		await vault.lock();
	} finally {
		vault.reset();
	}
}

/// The web pages' host in the app. Signing out is disconnecting (which runs
/// the account's cleanups); web app pages open in the system browser,
/// through Rust, which allows only the connected server's origin.
export function createDesktopHost(): AppHost {
	return {
		kind: 'desktop',
		signOutLabel: 'desktop.disconnect',
		async signOut() {
			// Locks only once every store agreed: a "no" keeps it all as it is.
			await disconnect(() => lockVault().catch(() => {}));
		},
		openWebApp(path) {
			void invoke('open_web_app', { path }).catch(() => {});
		},
		// The Windows Hello button (shown only where it is switched on).
		unlockExtra: HelloUnlock,
	};
}

let locking: Promise<void> | null = null;

/// Rust's lock (the tray's "Sperren", auto-lock, the system's lock or
/// suspend): locks, then confirms with `auto_lock(0)`. Unconfirmed, Rust
/// sends it again on its next tick (`idle.rs`). Locks that arrive while one
/// runs join it: a repeat sent before the confirmation must not lock the
/// vault again once it has been unlocked.
export function lockFromRust() {
	locking ??= (async () => {
		await lockVault().catch(() => {});
		await invoke('auto_lock', { minutes: 0 }).catch(() => {});
	})().finally(() => (locking = null));
	return locking;
}

/// `EVENT_LOCK` in lib.rs.
export const onTrayLock = () =>
	listen('vault://lock', () => void lockFromRust());
