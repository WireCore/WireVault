import type { PendingStore } from '@wirevault/client';
import type { Instance } from '@wirevault/client/stores/session';
import Constants from 'expo-constants';
import { reactive } from 'vue';

/// M-Update: the server names the oldest mobile app that may still write
/// (`GET /api/v1/instance`, `minMobileVersion`). An older app says so once
/// per start; "Nur lesen" goes on to the vault, which then only reads.

export const APP_VERSION = Constants.expoConfig?.version ?? '0.0.0';

export const compat = reactive({
	// The server's version and its minimum; null until a server answered.
	server: null as string | null,
	min: null as string | null,
	tooOld: false,
	// The user chose "Nur lesen" on M-Update (for this start).
	readOnly: false,
});

/// Compares dotted versions number by number ("0.10.0" after "0.9.1"); a
/// pre-release suffix is ignored.
export function compareVersions(a: string, b: string) {
	const parts = (v: string) => v.split('-')[0].split('.').map(Number);
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const d = (x[i] || 0) - (y[i] || 0);
		if (d) return Math.sign(d);
	}
	return 0;
}

// The first server with mobile sessions (`/connect-mobile`, `kind: mobile`);
// an older one names no `version` at all.
export const MIN_SERVER_VERSION = '0.1.0';

/// A server older than mobile sessions: connecting there cannot work.
export const serverTooOld = (instance: Instance) =>
	!instance.version ||
	compareVersions(instance.version, MIN_SERVER_VERSION) < 0;

/// Takes what the server said about itself.
export function checkCompat(instance: Instance, app = APP_VERSION) {
	compat.server = instance.version ?? null;
	compat.min = instance.minMobileVersion ?? null;
	compat.tooOld = !!compat.min && compareVersions(app, compat.min) < 0;
	if (!compat.tooOld) compat.readOnly = false;
}

// Nothing waits, and nothing may be added.
const READ_ONLY: PendingStore = {
	getValue: async () => null,
	setValue: async () => {
		throw new Error('READ_ONLY');
	},
	removeValue: async () => {},
};

/// The client's queue (`createClient({ pendingStore })`): while the app
/// only reads ("Nur lesen"), the client neither shows nor sends it (it
/// waits for the update), and a write that would wait is refused.
export const readOnlyAware = (queue: () => PendingStore) => () =>
	compat.readOnly ? READ_ONLY : queue();
