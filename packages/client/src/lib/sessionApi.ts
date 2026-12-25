import { apiFetch } from './http';

export type SessionDto = {
	id: string;
	createdAt: string;
	lastActiveAt: string;
	ipAddress: string | null;
	userAgent: string | null;
	current: boolean;
};

export const listSessions = () => apiFetch<SessionDto[]>('/api/v1/sessions');

export const revokeSession = (id: string) =>
	apiFetch<void>(`/api/v1/sessions/${encodeURIComponent(id)}`, {
		method: 'DELETE',
	});

/// Every session but the current one.
export const revokeOtherSessions = () =>
	apiFetch<void>('/api/v1/sessions', { method: 'DELETE' });

/// A new session for the browser extension (needs a fresh sign-in, else 403
/// A-RA). The token is in this answer only.
export const createExtensionSession = () =>
	apiFetch<{
		token: string;
		sessionId: string;
		userId: string;
		// Whose vault it opens: the extension names the account.
		name: string;
		email: string;
	}>('/api/v1/extension/sessions', { method: 'POST' });

/// A one-time code for the desktop app, bound to its PKCE `challenge` (needs a
/// fresh sign-in, else 403 A-RA). Valid 60 seconds, once. `kind` is `desktop`
/// unless the CLI or the mobile app asks.
export const createDesktopCode = async (
	challenge: string,
	kind?: 'desktop' | 'cli' | 'mobile'
) =>
	(
		await apiFetch<{ code: string }>('/api/v1/desktop/codes', {
			method: 'POST',
			body: kind ? { challenge, kind } : { challenge },
		})
	).code;

/// The desktop app's own session for the code from its loopback callback and
/// its PKCE `verifier` (no sign-in). `400 DC-CODE` for a used, expired or
/// unknown code or a wrong verifier.
export const exchangeDesktopCode = (code: string, verifier: string) =>
	apiFetch<{
		token: string;
		sessionId: string;
		userId: string;
		// Only for the mobile app's session: whose vault it opens.
		name?: string;
		email?: string;
	}>('/api/v1/desktop/sessions', {
		method: 'POST',
		body: { code, verifier },
	});

/// The browser extension's, the desktop app's and the CLI's sessions start
/// their user agent with these (the server's,
/// `apps/server/src/lib/clientSession.ts`).
export const EXTENSION_AGENT = 'WireVault extension';
export const DESKTOP_AGENT = 'WireVault desktop';
export const CLI_AGENT = 'WireVault CLI';
export const MOBILE_AGENT = 'WireVault mobile';

export const isExtensionAgent = (userAgent: string | null) =>
	userAgent?.startsWith(EXTENSION_AGENT) ?? false;

export const isDesktopAgent = (userAgent: string | null) =>
	userAgent?.startsWith(DESKTOP_AGENT) ?? false;

export const isMobileAgent = (userAgent: string | null) =>
	userAgent?.startsWith(MOBILE_AGENT) ?? false;

export const isCliAgent = (userAgent: string | null) =>
	userAgent?.startsWith(CLI_AGENT) ?? false;

// shortcut: first match wins and versions are ignored, so a rare browser
// shows as its engine's family; upgrade to a parser if that ever matters.
const BROWSERS: [RegExp, string][] = [
	[/Edg\//, 'Edge'],
	[/OPR\/|Opera/, 'Opera'],
	[/Firefox\//, 'Firefox'],
	[/Chrome\/|Chromium\//, 'Chrome'],
	[/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
	[/Windows/, 'Windows'],
	[/Android/, 'Android'],
	[/iPhone|iPad|iOS/, 'iOS'],
	[/Mac OS X|Macintosh/, 'macOS'],
	[/CrOS/, 'ChromeOS'],
	[/Linux/, 'Linux'],
];
// The CLI's `<os>`: Rust's `std::env::consts::OS`.
const CLI_SYSTEMS: [RegExp, string][] = [
	[/^windows$/i, 'Windows'],
	[/^macos$/i, 'macOS'],
	[/^linux$/i, 'Linux'],
];

/// Browser and operating system from a user agent, coarse. Empty parts are
/// left out; an unknown agent gives an empty string. The CLI's
/// `WireVault CLI/<version> (<os>)` gives its system, an unknown one as is.
export function describeAgent(userAgent: string | null): string {
	if (!userAgent) return '';
	const os = /WireVault CLI\/\S+ \(([^)]+)\)/.exec(userAgent)?.[1];
	if (os) return CLI_SYSTEMS.find(([re]) => re.test(os))?.[1] ?? os;
	const pick = (list: [RegExp, string][]) =>
		list.find(([re]) => re.test(userAgent))?.[1];
	return [pick(BROWSERS), pick(SYSTEMS)].filter(Boolean).join(', ');
}
