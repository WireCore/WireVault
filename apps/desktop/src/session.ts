import { reactive } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { setTransport } from '@wirevault/client/lib/http';
import { revokeSession } from '@wirevault/client/lib/sessionApi';
import { version } from '../package.json';

/// The app's connection to one WireVault server. The token lives in the
/// system's keyring (Rust, `secrets.rs`) and in memory, never in
/// localStorage; localStorage keeps only which server and account it was.

/// What every account-bound local store is keyed by.
export type Account = { server: string; userId: string };
// `noKeystore`: storing failed. A locked keyring reads as "no entry", so
// the next start would not know otherwise.
// `name` and `email` name the account on the unlock screen (not secrets;
// the token entry never holds them). Records from before have neither.
type Saved = Account & {
	sessionId: string;
	noKeystore?: boolean;
	name?: string;
	email?: string;
};

/// `connect_start`'s answer: the checked origin, and whether it is plain
/// http to a private address (the view warns).
export type Started = { server: string; insecure: boolean };

const SAVED = 'wirevault:connection';

const initial = () => ({
	state: 'disconnected' as 'disconnected' | 'connected' | 'expired',
	// The last server, also while disconnected: the view offers it again.
	server: null as string | null,
	userId: null as string | null,
	sessionId: null as string | null,
	name: null as string | null,
	email: null as string | null,
	// The keyring is missing: connect again on every start.
	noKeystore: false,
	// Cleanups that failed on the last disconnect.
	leftovers: [] as string[],
});

export const session = reactive(initial());
let token: string | null = null;

/// API calls go to `server` with the session's token.
function use(server: string) {
	setTransport(server, { kind: 'bearer', token: () => token });
}

function load(): Saved | null {
	try {
		return JSON.parse(
			localStorage.getItem(SAVED) ?? 'null'
		) as Saved | null;
	} catch {
		return null;
	}
}

/// On start: the stored session of the last server, if the keyring has it.
export async function restore() {
	const saved = load();
	if (!saved) return;
	session.server = saved.server;
	try {
		token = await invoke<string | null>('session_token', {
			server: saved.server,
		});
	} catch {
		session.noKeystore = true;
		return;
	}
	if (!token) {
		session.noKeystore = !!saved.noKeystore;
		return;
	}
	use(saved.server);
	Object.assign(session, { ...saved, state: 'connected', noKeystore: false });
}

/// Checks the address and opens the browser on the server's connect page.
/// Rejects with the Rust error's name (`address`, `browser`, ...).
export const start = (server: string) =>
	invoke<Started>('connect_start', { server });

/// The app's session from Rust's exchange (`connect_wait`).
type Created = {
	token: string;
	sessionId: string;
	userId: string;
	name?: string;
	email?: string;
};

/// Waits for the browser's callback, which Rust exchanges for the app's own
/// session (the origin enters the HTTP scope only then), and stores its
/// token. Rejects with the Rust error's name, or an `Error` with the
/// server's code (`DC-CODE`: its names have a hyphen, Rust's none).
export async function finish(server: string) {
	const created = await invoke<Created>('connect_wait', {
		agent: appAgent(),
	}).catch((error: unknown) => {
		throw typeof error === 'string' && error.includes('-')
			? new Error(error)
			: error;
	});
	token = null;
	use(server);
	const old = load();
	token = created.token;
	const stored = await invoke<boolean>('session_store', {
		token: created.token,
	});
	const saved: Saved = {
		server,
		userId: created.userId,
		sessionId: created.sessionId,
		noKeystore: !stored,
		name: created.name,
		email: created.email,
	};
	// The record names the new account together with its token, before
	// anything asks: a restart in between never pairs the old account (its
	// queue, its copy) with the new token.
	localStorage.setItem(SAVED, JSON.stringify(saved));
	Object.assign(session, { ...saved, state: 'connected', leftovers: [] });
	// Another account than the stored one: the old one's local data goes
	// (its stores may keep what the user wants kept).
	if (old && (old.server !== server || old.userId !== created.userId))
		session.leftovers = await cleanUp(
			{ server: old.server, userId: old.userId },
			true
		);
}

/// Ends a connect in progress (`finish` rejects with `cancelled`).
export const cancel = () => void invoke('connect_cancel');

/// Any 401: the session ended at the server. Its token is useless; the
/// account's local data stays for the next connect of the same account.
export function expire() {
	if (session.state !== 'connected') return;
	token = null;
	session.state = 'expired';
	void invoke('session_forget').catch(() => {});
}

// ---- Disconnect hooks: account-bound stores (offline copy, queue, agent and
// socket approvals, pairing, Hello wrap) register how they are deleted.

// `switching`: another account connected, so the store may keep its data
// for this one's next connect.
type Cleanup = (account: Account, switching: boolean) => unknown;
type Confirm = (account: Account) => boolean | Promise<boolean>;
const cleanups = new Map<string, Cleanup>();
const confirms = new Map<string, Confirm>();

/// Runs on every disconnect, after the session ended, and when another
/// account connects; `name` is what the view reports if it fails.
export const onDisconnect = (name: string, cleanup: Cleanup) =>
	void cleanups.set(name, cleanup);

/// Asked before anything happens (the queue when it is not empty); `false`
/// keeps the connection.
export const confirmDisconnect = (name: string, confirm: Confirm) =>
	void confirms.set(name, confirm);

// Every cleanup of `account`; the names of those that failed.
async function cleanUp(account: Account, switching: boolean) {
	const failed = await Promise.all(
		[...cleanups].map(async ([name, cleanup]) => {
			try {
				await cleanup(account, switching);
			} catch {
				return [name];
			}
			return [];
		})
	);
	return failed.flat();
}

/// How long disconnecting waits for the server to end the session.
export const SIGN_OUT_MS = 5000;

/// Ends the session at the server and deletes the token and everything
/// local of this account. `false` if a store said no. `before` runs once
/// every store agreed (the host locks there). A failing cleanup stops none
/// of the others; its name lands in `session.leftovers`.
export async function disconnect(before?: () => Promise<unknown>) {
	const saved = load();
	const account = saved && { server: saved.server, userId: saved.userId };
	if (account) {
		for (const confirm of confirms.values())
			if (!(await confirm(account))) return false;
	}
	await before?.();
	if (saved && token) {
		// Already ended, unreachable or too slow: forget it locally all the
		// same.
		await Promise.race([
			revokeSession(saved.sessionId).catch(() => {}),
			new Promise((done) => setTimeout(done, SIGN_OUT_MS)),
		]);
	}
	token = null;
	await invoke('session_forget').catch(() => {});
	const failed = account ? await cleanUp(account, false) : [];
	localStorage.removeItem(SAVED);
	Object.assign(session, {
		...initial(),
		server: session.server,
		noKeystore: session.noKeystore,
		leftovers: failed,
	});
	return true;
}

// ---- User agent: the session list names the session by the system.

/// `WireVault desktop/<version> (<platform>)`, the platform from the
/// WebView's agent; the server puts `WireVault desktop; ` in front.
export function appAgent(webview = navigator.userAgent) {
	const platform = /\(([^)]*)\)/.exec(webview)?.[1];
	return `WireVault desktop/${version}${platform ? ` (${platform})` : ''}`;
}

/// The HTTP plugin's `fetch` sends `tauri-plugin-http/<version>` otherwise.
export const withAgent =
	(send: typeof fetch): typeof fetch =>
	(input, init) =>
		send(input, {
			...init,
			headers: {
				...(init?.headers as Record<string, string> | undefined),
				'user-agent': appAgent(),
			},
		});

/// Tests only: a fresh start.
export function resetForTests() {
	Object.assign(session, initial());
	token = null;
	cleanups.clear();
	confirms.clear();
}
