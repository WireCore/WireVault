import { createAuthClient } from 'better-auth/vue';

// Same origin: the server serves the app and `/api/auth`.
export const authClient = createAuthClient();
