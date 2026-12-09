import { authClient } from './authClient';

/// Signs in again with the login password, which makes the session fresh
/// (a 403 A-RA from the keys API asks for this). Returns false if refused and
/// `'two-factor'` if the account needs the second step (`TotpStep`) first.
export async function reauthenticate(email: string, password: string) {
	const result = await authClient.signIn.email({ email, password });
	if (result.error) return false;
	return (result.data as { twoFactorRedirect?: boolean } | null)
		?.twoFactorRedirect
		? ('two-factor' as const)
		: true;
}
