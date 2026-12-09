/// The error code of a failed call. Refusals come as `{code, detail}` (the
/// project format) or `{code, message}` (from inside better-auth, which also
/// has its own codes such as USER_ALREADY_EXISTS).
export function errorCode(error: unknown): string | undefined {
	const code = (error as { code?: unknown } | null | undefined)?.code;
	return typeof code === 'string' ? code : undefined;
}
