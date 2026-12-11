import { createAuthClient } from 'better-auth/vue';
import {
	organizationClient,
	twoFactorClient,
} from 'better-auth/client/plugins';
import { passkeyClient } from '@better-auth/passkey/client';
import { ssoClient } from '@better-auth/sso/client';

// Same origin: the server serves the app and `/api/auth`.
export const authClient = createAuthClient({
	plugins: [
		twoFactorClient(),
		passkeyClient(),
		organizationClient(),
		ssoClient(),
	],
});
