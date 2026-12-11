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
