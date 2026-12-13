import { reactive } from 'vue';
import { invoke } from '@tauri-apps/api/core';

/// `Status` in update.rs.
export interface UpdateStatus {
	enabled: boolean;
	/// Why it is off: no key (development, E2E) or a broken release config.
	reason: 'key' | 'config' | null;
	current: string;
	update: { version: string; notes: string | null } | null;
	failed: boolean;
}

/// The last check, shared by the settings and the notice at the top.
export const updates = reactive({
	status: null as UpdateStatus | null,
	checking: false,
	installing: false,
	error: null as 'check' | 'install' | null,
});

/// At start (`manual` false) silent: only a found update shows. A failed
/// check keeps what the last one found, as Rust does.
export async function checkForUpdates(manual = false) {
	updates.checking = true;
	updates.error = null;
	const status = await invoke<UpdateStatus>('update_check').catch(() => null);
	updates.checking = false;
	if (status && (!status.failed || !updates.status)) updates.status = status;
	if (manual && (!status || status.failed)) updates.error = 'check';
}

/// Comes back only on failure: an installed update restarts the app.
export async function installUpdate() {
	updates.installing = true;
	updates.error = null;
	await invoke('update_install').catch(() => (updates.error = 'install'));
	updates.installing = false;
}
