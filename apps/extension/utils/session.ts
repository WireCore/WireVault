import { storage } from 'wxt/utils/storage';
import { apiFetch, setTransport } from '@wirevault/client/lib/http';
import { revokeSession } from '@wirevault/client/lib/sessionApi';
import { pagesOf } from './candidates';
import { acceptConnect, hostPattern } from './connect';
import { idbItem } from './idb';
import { unpair } from './desktop';
import { cache } from './offline';
import { clearKey } from './unlocked';

/// The extension's connection to a WireVault server: the server origin the
/// user entered, and once the web app handed it over, the session. The token
/// stays in the extension's IndexedDB (no content script reads it) so that
/// syncing works after a browser restart; without the master password it
/// opens no data.

export type Connection = {
	server: string;
	token: string;
	sessionId: string;
	userId: string;
	// The account (connected through an older server: neither).
	name?: string;
	email?: string;
};
export type Status = {
	server: string | null;
	state: 'disconnected' | 'connected' | 'expired';
	// The account's name, else its e-mail, where known.
	name?: string;
};

export const server = storage.defineItem<string | null>('local:server', {
	fallback: null,
});
export const connection = idbItem<Connection>('connection');
// The origin of the connect in progress: only then is a token taken.
const connecting = storage.defineItem<string | null>('session:connecting', {
	fallback: null,
});

const SCRIPT_ID = 'connect';

/// Whether the sender's frame or its top page is the connected server's own
/// web app: no autofill, generator or save question there (its master
/// password never goes into the vault).
export async function onServer(sender: Browser.runtime.MessageSender) {
	const origin = await server.getValue();
	return (
		!!origin &&
		pagesOf(sender).some((page) => new URL(page).origin === origin)
	);
}

/// Runs the connect script on the server's host while a connect is pending.
async function registerConnectScript(origin: string) {
	await unregisterConnectScript();
	await browser.scripting.registerContentScripts([
		{
			id: SCRIPT_ID,
			matches: [hostPattern(origin)],
			js: ['content-scripts/connect.js'],
			runAt: 'document_start',
			persistAcrossSessions: false,
		},
	]);
}

async function unregisterConnectScript() {
	try {
		await browser.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
	} catch {
		// Not registered.
	}
}

/// API calls with the session's own token against its server.
export function use(current: Connection) {
	setTransport(current.server, {
		kind: 'bearer',
		token: () => current.token,
	});
}

/// Starts connecting to `origin` (the host permission is granted already):
/// ends an earlier session, then opens the web app's connect page.
export async function connect(origin: string) {
	await disconnect();
	await server.setValue(origin);
	await connecting.setValue(origin);
	await registerConnectScript(origin);
	await browser.tabs.create({ url: `${origin}/connect-extension` });
}

/// Background: whether a connect to the sender's exact origin (scheme, host
/// and port) is in progress; only then does the page create the session.
export async function receiveHello(sender: Browser.runtime.MessageSender) {
	const origin = await connecting.getValue();
	return { ok: !!origin && sender.origin === origin };
}

/// Background: the token the connect script passed on, kept only while a
/// connect is in progress and only if it comes from that server's exact
/// origin.
export async function receiveConnect(
	message: unknown,
	sender: Browser.runtime.MessageSender
) {
	const origin = await connecting.getValue();
	const accepted = acceptConnect(message, sender.origin, origin);
	if (!origin || !accepted) return { ok: false };
	await connection.setValue({ server: origin, ...accepted });
	await connecting.removeValue();
	await unregisterConnectScript();
	return { ok: true };
}

/// Whether the session still works, asked at the server (not the offline
/// copy): a 401 means it ended (revoked, expired, the WireCloud 12-hour
/// limit), and it is forgotten. Offline counts as connected.
export async function status(): Promise<Status> {
	const origin = await server.getValue();
	const current = await connection.getValue();
	if (!current) return { server: origin, state: 'disconnected' };
	use(current);
	try {
		await apiFetch('/api/v1/keys/me', { cache: 'no-store' });
	} catch (error) {
		if ((error as { status?: number }).status === 401) {
			await connection.removeValue();
			return { server: origin, state: 'expired' };
		}
	}
	const name = current.name || current.email;
	return { server: origin, state: 'connected', ...(name && { name }) };
}

/// Ends the session at the server and forgets everything local: locked, no
/// offline copy.
export async function disconnect() {
	await clearKey();
	const current = await connection.getValue();
	if (current) {
		// The pairing belongs to the account.
		await unpair(current).catch(() => {});
		use(current);
		// Already ended or unreachable: forget it locally all the same.
		await revokeSession(current.sessionId).catch(() => {});
	}
	await connection.removeValue();
	await server.removeValue();
	await connecting.removeValue();
	await cache.removeValue();
	await unregisterConnectScript();
}
