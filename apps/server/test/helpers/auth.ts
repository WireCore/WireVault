import { vi } from 'vitest';

export const USER_ID = 'user-1';

type Login = {
	userId: string;
	role: string;
	sessionAgeMs: number;
	sessionId: string;
} | null;
let login: Login = null;

// Replaces src/lib/auth.ts (see alias in vitest.config.ts): better-auth would
// open a database connection on import.
export const auth = {
	api: { getSession: vi.fn(), requestPasswordReset: vi.fn() },
	handler: vi.fn(),
};

export function loginAs(
	userId: string = USER_ID,
	options: { role?: string; sessionAgeMs?: number; sessionId?: string } = {}
) {
	login = {
		userId,
		role: options.role ?? 'user',
		sessionAgeMs: options.sessionAgeMs ?? 0,
		sessionId: options.sessionId ?? 'session-1',
	};
	installAuthMock();
}

export function logout() {
	login = null;
	installAuthMock();
}

export function installAuthMock() {
	auth.api.getSession.mockImplementation(async () =>
		login === null
			? null
			: {
					user: { id: login.userId, instanceRole: login.role },
					session: {
						id: login.sessionId,
						createdAt: new Date(Date.now() - login.sessionAgeMs),
					},
				}
	);
	auth.handler.mockResolvedValue(
		new Response(JSON.stringify({ ok: true }), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		})
	);
}
