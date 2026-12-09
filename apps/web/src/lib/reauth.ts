import { authClient } from './authClient';

/// Signs in again with the login password, which makes the session fresh
/// (a 403 A-RA from the keys API asks for this). Returns false if refused and
/// `'two-factor'` if the account needs the second step (`TotpStep`) first.
/// False means a wrong password only; `'rate-limited'` and `'error'` are the
/// other failures.
export async function reauthenticate(email: string, password: string) {
	const result = await authClient.signIn.email({ email, password });
	if (result.error) {
		const { status, code } = result.error as {
			status?: number;
			code?: string;
		};
		return status === 429
			? ('rate-limited' as const)
			: code === 'INVALID_EMAIL_OR_PASSWORD' || status === 401
				? false
				: ('error' as const);
	}
	return (result.data as { twoFactorRedirect?: boolean } | null)
		?.twoFactorRedirect
		? ('two-factor' as const)
		: true;
}
