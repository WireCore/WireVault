import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AppHost } from '@web/host';
import { useVaultStore } from '@wirevault/client/stores/vault';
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
	};
}

/// Rust's lock: the tray's "Sperren", auto-lock and the system's lock or
/// suspend (`EVENT_LOCK` in lib.rs).
export const onTrayLock = () => listen('vault://lock', () => void lockVault());
