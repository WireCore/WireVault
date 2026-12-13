import { reactive, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { useVaultStore } from '@wirevault/client/stores/vault';
import type { AgentStatus } from '../agent/agentStore';
import { onDisconnect, session, type Account } from '../session';

/// The browser extension's side in the WebView ("Mit der
/// Browser-Extension zusammenarbeiten"). Rust serves its ops on the local
/// socket and wraps the account key (`src-tauri/src/ipc/extension.rs`);
/// here live the pairings and the choice how an unlock is approved.
///
/// Per account and device, in localStorage, never in the vault: the paired
/// extensions (their public key and label) and the mode, "Jedes Mal fragen"
/// (default) or "Gekoppelter Extension vertrauen". Deleted with the
/// disconnect of the account, together with the app's pairing key in the
/// keyring. Whether the extension's ops run is per device.

export type Pairing = {
	id: string;
	// base64url, as the extension sent it.
	publicKey: string;
	label: string;
	pairedAt: string;
};

type Settings = { trust: boolean; pairings: Pairing[] };

const ENABLED = 'wirevault:extension:enabled';
const key = (account: Account) =>
	`wirevault:extension:${account.server}|${account.userId}`;
const empty = (): Settings => ({ trust: false, pairings: [] });

export const extension = reactive({
	enabled: false,
	status: null as AgentStatus | null,
	// The connected account's.
	settings: empty(),
});

const account = (): Account | null =>
	session.server && session.userId
		? { server: session.server, userId: session.userId }
		: null;

function load(current: Account | null): Settings {
	try {
		const stored = current && localStorage.getItem(key(current));
		return stored
			? { ...empty(), ...(JSON.parse(stored) as Partial<Settings>) }
			: empty();
	} catch {
		return empty();
	}
}

function save() {
	const current = account();
	if (current)
		localStorage.setItem(key(current), JSON.stringify(extension.settings));
}

export const pairingOf = (publicKey: string | null | undefined) =>
	extension.settings.pairings.find((p) => p.publicKey === publicKey);

/// After the user confirmed the code: a key paired again replaces its
/// earlier entry.
export function addPairing(publicKey: string, label: string) {
	extension.settings.pairings = [
		...extension.settings.pairings.filter((p) => p.publicKey !== publicKey),
		{
			id: crypto.randomUUID(),
			publicKey,
			label,
			pairedAt: new Date().toISOString(),
		},
	];
	save();
}

export function removePairing(id: string) {
	extension.settings.pairings = extension.settings.pairings.filter(
		(p) => p.id !== id
	);
	save();
}

export function setTrust(trust: boolean) {
	extension.settings.trust = trust;
	save();
}

const b64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');

/// The open account key for Rust, which wraps it to the extension and
/// wipes it: base64url. The worker's copy is cleared here; the string
/// cannot be.
export async function accountKey() {
	const bytes = await cryptoApi.exportKey(
		useVaultStore().unlockedKeys().handle
	);
	try {
		return b64url(bytes);
	} finally {
		bytes.fill(0);
	}
}

/// Starts or stops the extension's ops (and writes the host manifests);
/// the choice is kept for the next start.
export async function setExtensionEnabled(on: boolean) {
	if (on) localStorage.setItem(ENABLED, '1');
	else localStorage.removeItem(ENABLED);
	extension.enabled = on;
	extension.status = await invoke<AgentStatus>('ipc_extension', {
		on,
	}).catch(() => ({
		running: false,
		address: null,
		error: 'failed' as const,
	}));
}

/// At start: the account's settings on every change, the disconnect hook,
/// the stored switch.
export async function startExtension() {
	onDisconnect('Browser-Extension', async (gone, switching) => {
		// Another account connected: this one's pairing waits for its return.
		if (switching) return;
		localStorage.removeItem(key(gone));
		await invoke('extension_forget', {
			server: gone.server,
			userId: gone.userId,
		}).catch((error: unknown) => {
			// Without a keyring there never was a pairing key.
			if (!session.noKeystore) throw error;
		});
	});
	watch(
		() => [session.server, session.userId],
		() => (extension.settings = load(account())),
		{ immediate: true }
	);
	await setExtensionEnabled(localStorage.getItem(ENABLED) === '1');
}
