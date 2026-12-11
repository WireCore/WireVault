type Reply<T> = Promise<{
	data: T | null;
	error: { message?: string; code?: string; status?: number } | null;
}>;

/// What the stores use of the host app's better-auth client. The web app
/// passes its cookie client; `createClient` sets it.
export type AuthClient = {
	getSession(options?: {
		query?: { disableCookieCache?: boolean };
		fetchOptions?: {
			onResponse?: (context: { response: Response }) => void;
		};
	}): Reply<{ user: object; session: { createdAt: Date } }>;
	signOut(): Promise<unknown>;
	passkey: { listUserPasskeys(): Reply<object[]> };
	organization: {
		create(body: {
			name: string;
			slug: string;
		}): Reply<{ id: string; members: ({ id: string } | undefined)[] }>;
	};
};

export let authClient: AuthClient;

export function setAuthClient(client: AuthClient) {
	authClient = client;
}
