import { ApiError } from './errors';
import { useVaultStore } from '../stores/vault';

/// A better-auth organization change → its data, or an `ApiError` with the
/// server's code and the whole error body (O-LM carries `vaultIds`). Goes
/// through `withProof`: the server wants the possession proof (K-PR).
export async function orgCall<T>(
	call: () => Promise<{ data: T | null; error: unknown }>
): Promise<T> {
	return useVaultStore().withProof(async () => {
		const { data, error } = await call();
		if (error || data === null) {
			const e = error as { code?: string; status?: number } | null;
			throw new ApiError(e?.code, e?.status ?? 500, error);
		}
		return data;
	});
}
