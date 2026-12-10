/// The error code of a failed call. Refusals come as `{code, detail}` (the
/// project format) or `{code, message}` (from inside better-auth, which also
/// has its own codes such as USER_ALREADY_EXISTS).
export function errorCode(error: unknown): string | undefined {
	const code = (error as { code?: unknown } | null | undefined)?.code;
	return typeof code === 'string' ? code : undefined;
}

/// A refused call: `code` is the server's error code (`K-EX`, `A-RA` …),
/// `body` the parsed JSON answer (e.g. `{ current }` on 409 S-CF),
/// `retryAfter` the seconds of a `Retry-After` header (429).
export class ApiError extends Error {
	constructor(
		readonly code: string | undefined,
		readonly status: number,
		readonly body: unknown = null,
		readonly retryAfter?: number
	) {
		super(code ?? `HTTP ${status}`);
	}
}
