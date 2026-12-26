import { noAuth } from '@wirevault/client/lib/noAuth';

/// The app has no cookie client: /api/auth refuses bearer tokens (PV-SVC),
/// and better-auth's client throws on the WebView's tauri:// origin. The
/// client's `noAuth` answers every call, on any path, as the server would,
/// without a request. The web pages get this module in place of their
/// `lib/authClient.ts` (vite.config.ts); the actions that would need it open
/// the web app instead.
export const authClient = noAuth;
