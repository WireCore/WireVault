import { createAuthClient } from 'better-auth/vue';
import { twoFactorClient } from 'better-auth/client/plugins';

// Same origin: the server serves the app and `/api/auth`.
export const authClient = createAuthClient({
	plugins: [twoFactorClient()],
});
