import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { authClient } from '../lib/authClient';
import { apiUrl } from '../lib/http';
import { useVaultStore } from './vault';

export type Instance = {
	// `wirecloud`: accounts sign in through WireCloud (`wirecloudUrl`), and
	// the local sign-in paths answer 403 A-OFF.
	authMode?: 'local' | 'wirecloud';
	wirecloudUrl?: string;
	// Where WireCloud's app is, for links.
	wirecloudAppUrl?: string;
	registration: 'setup' | 'invite' | 'open' | 'closed';
	mail: boolean;
	require2fa?: boolean;
	// The instance's public address (`PUBLIC_URL`), for the mobile app's QR
	// code.
	publicUrl?: string;
	// The server's version and the oldest mobile app that may write.
	version?: string;
	minMobileVersion?: string;
	// The largest file a Send takes, in bytes.
	sendMaxFileBytes?: number;
	// The same for an attachment.
	attachmentMaxFileBytes?: number;
};
/// The form that ends the WireCloud session (posted, see endSession).
export type EndSession = { endpoint: string; params: Record<string, string> };
export type Passkey = { id: string; name?: string | null };
export type SessionUser = {
	id: string;
	email: string;
	name?: string;
	// The picture, a data URL (WireCloud's; local accounts have none).
	image?: string | null;
	// Where the account lives, for hosts that know no more (the desktop
	// app): the second line of the account row.
	host?: string;
	instanceRole?: string;
	twoFactorEnabled?: boolean;
};

export const useSessionStore = defineStore('session', () => {
	const user = ref<SessionUser | null>(null);
	const instance = ref<Instance | null>(null);
	const loaded = ref(false);
	const passkeys = ref<Passkey[]>([]);
	// A second factor is TOTP or at least one passkey.
	const hasSecondFactor = computed(
		() => !!user.value?.twoFactorEnabled || passkeys.value.length > 0
	);

	const wirecloud = computed(() => instance.value?.authMode === 'wirecloud');

	// A failed list is unknown, not "no passkey": the router then lets the
	// user in and the server's 403 A-2FA stays the gate.
	const passkeysUnknown = ref(false);

	async function refreshPasskeys() {
		const { data, error } = await authClient.passkey.listUserPasskeys();
		passkeysUnknown.value = !!error || !data;
		passkeys.value = (data as Passkey[] | null) ?? [];
	}

	async function load() {
		const [session, response] = await Promise.all([
			authClient.getSession(),
			fetch(apiUrl('/api/v1/instance')),
		]);
		user.value = (session.data?.user as SessionUser | undefined) ?? null;
		instance.value = response.ok
			? ((await response.json()) as Instance)
			: null;
		// Only needed to tell whether the router must send the user to the
		// setup; `wirecloud` mode has no local factors (403).
		if (
			!wirecloud.value &&
			user.value &&
			instance.value?.require2fa &&
			!user.value.twoFactorEnabled
		)
			await refreshPasskeys();
		loaded.value = true;
	}

	/// `wirecloud` mode: where the browser ends the WireCloud session too, or
	/// null (then the sign-out stays local). Asked while the session exists.
	async function endSession(): Promise<EndSession | null> {
		try {
			// A hanging server must not hold the sign-out: it stays local.
			const response = await fetch(
				apiUrl('/api/v1/wirecloud/end-session'),
				{ signal: AbortSignal.timeout(5000) }
			);
			if (!response.ok) return null;
			const end = (await response.json()) as Partial<EndSession>;
			return end.endpoint ? (end as EndSession) : null;
		} catch {
			return null;
		}
	}

	/// Locks and signs out; in `wirecloud` mode the form that ends the
	/// WireCloud session too (the web app posts it), otherwise null.
	async function signOut(): Promise<EndSession | null> {
		const end = wirecloud.value ? await endSession() : null;
		const vault = useVaultStore();
		// Signing out must not depend on the WASM worker.
		try {
			await vault.lock();
		} finally {
			vault.reset();
			// Local state first: a failed request must not keep the user in.
			user.value = null;
			passkeys.value = [];
			passkeysUnknown.value = false;
			await authClient.signOut();
		}
		return end;
	}

	return {
		user,
		instance,
		loaded,
		passkeys,
		hasSecondFactor,
		wirecloud,
		passkeysUnknown,
		refreshPasskeys,
		load,
		signOut,
	};
});
