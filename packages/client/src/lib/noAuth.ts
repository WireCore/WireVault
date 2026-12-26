import type { AuthClient } from './authClient';

/// The auth client of hosts without a cookie session (the extension, the
/// desktop app): /api/auth refuses bearer tokens (PV-SVC), so every call,
/// on any path (`getSession`, `organization.leave`, `twoFactor.enable`,
/// ...), answers as the server would, without a request.
const refused = () =>
	Promise.resolve({ data: null, error: { code: 'PV-SVC', status: 403 } });
const anyPath: ProxyHandler<typeof refused> = {
	// Not a thenable: `await noAuth` must not call it.
	get: (_, key) => (key === 'then' ? undefined : new Proxy(refused, anyPath)),
};

export const noAuth = new Proxy(refused, anyPath) as unknown as AuthClient;
