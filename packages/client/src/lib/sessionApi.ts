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
	apiFetch<{ token: string; sessionId: string; userId: string }>(
		'/api/v1/extension/sessions',
		{ method: 'POST' }
	);

/// A one-time code for the desktop app, bound to its PKCE `challenge` (needs a
/// fresh sign-in, else 403 A-RA). Valid 60 seconds, once.
export const createDesktopCode = async (challenge: string) =>
	(
		await apiFetch<{ code: string }>('/api/v1/desktop/codes', {
			method: 'POST',
			body: { challenge },
		})
	).code;

/// The desktop app's own session for the code from its loopback callback and
/// its PKCE `verifier` (no sign-in). `400 DC-CODE` for a used, expired or
/// unknown code or a wrong verifier.
export const exchangeDesktopCode = (code: string, verifier: string) =>
	apiFetch<{ token: string; sessionId: string; userId: string }>(
		'/api/v1/desktop/sessions',
		{ method: 'POST', body: { code, verifier } }
	);

/// The browser extension's and the desktop app's sessions start their user
/// agent with these (the server's, `apps/server/src/lib/clientSession.ts`).
export const EXTENSION_AGENT = 'WireVault extension';
export const DESKTOP_AGENT = 'WireVault desktop';

export const isExtensionAgent = (userAgent: string | null) =>
	userAgent?.startsWith(EXTENSION_AGENT) ?? false;

export const isDesktopAgent = (userAgent: string | null) =>
	userAgent?.startsWith(DESKTOP_AGENT) ?? false;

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

/// Browser and operating system from a user agent, coarse. Empty parts are
/// left out; an unknown agent gives an empty string.
export function describeAgent(userAgent: string | null): string {
	if (!userAgent) return '';
	const pick = (list: [RegExp, string][]) =>
		list.find(([re]) => re.test(userAgent))?.[1];
	return [pick(BROWSERS), pick(SYSTEMS)].filter(Boolean).join(', ');
}
