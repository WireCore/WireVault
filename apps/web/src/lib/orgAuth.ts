import { ApiError } from './errors';

/// Result of a better-auth organization call → its data, or an `ApiError`
/// with the server's code and the whole error body (O-LM carries `vaultIds`).
export async function orgCall<T>(
	call: Promise<{ data: T | null; error: unknown }>
): Promise<T> {
	const { data, error } = await call;
	if (error || data === null) {
		const e = error as { code?: string; status?: number } | null;
		throw new ApiError(e?.code, e?.status ?? 500, error);
	}
	return data;
}
