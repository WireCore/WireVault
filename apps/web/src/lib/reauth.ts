import { authClient } from './authClient';

/// Signs in again with the login password, which makes the session fresh
/// (a 403 A-RA from the keys API asks for this). Returns false if refused and
/// `'two-factor'` if the account needs the second step (`TotpStep`) first.
/// False means a wrong password only; `'rate-limited'` and `'error'` are the
/// other failures. `'passkey'`: the account signs in with a passkey only
/// (403 A-PK), see `reauthenticateWithPasskey`. After `'two-factor'` and
/// `'passkey'` the old session cookie is gone.
export async function reauthenticate(email: string, password: string) {
	const result = await authClient.signIn.email({ email, password });
	if (result.error) {
		const { status, code } = result.error as {
			status?: number;
			code?: string;
		};
		return status === 429
			? ('rate-limited' as const)
			: code === 'A-PK'
				? ('passkey' as const)
				: code === 'INVALID_EMAIL_OR_PASSWORD' || status === 401
					? false
					: ('error' as const);
	}
	return (result.data as { twoFactorRedirect?: boolean } | null)
		?.twoFactorRedirect
		? ('two-factor' as const)
		: true;
}

/// Signs in again with a passkey: a fresh session without the password.
/// `'foreign'`: the passkey of another account than `userId`; the browser now
/// holds that account's session, the caller must sign out.
export async function reauthenticateWithPasskey(userId: string) {
	const { data, error } = await authClient.signIn.passkey();
	if (error || !data) return false;
	return (data as { user?: { id?: string } }).user?.id === userId
		? true
		: ('foreign' as const);
}

/// `wirecloud` mode: signs in at WireCloud, which comes back to `callbackURL`
/// (a refusal to `/login?wc_error=…`). The browser leaves the app, so the
/// vault is locked afterwards. Also the fresh-session step there.
export const signInWithWireCloud = (callbackURL: string) =>
	authClient.signIn.sso({
		providerId: 'wirecloud',
		callbackURL,
		errorCallbackURL: '/login',
	});
