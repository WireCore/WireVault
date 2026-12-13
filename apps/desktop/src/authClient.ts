import type { AuthClient } from '@wirevault/client';

/// The app has no cookie client: /api/auth refuses bearer tokens (PV-SVC),
/// and better-auth's client throws on the WebView's tauri:// origin. Every
/// call, on any path (`organization.leave`, `twoFactor.enable`, ...),
/// answers as the server would, without a request. The web pages get this
/// module in place of their `lib/authClient.ts` (vite.config.ts); the
/// actions that would need it open the web app instead.
const refused = () =>
	Promise.resolve({ data: null, error: { code: 'PV-SVC', status: 403 } });
const anyPath: ProxyHandler<typeof refused> = {
	// Not a thenable: `await authClient` must not call it.
	get: (_, key) => (key === 'then' ? undefined : new Proxy(refused, anyPath)),
};

export const authClient = new Proxy(refused, anyPath) as unknown as AuthClient;
