import { authClient } from './authClient';

/// Signs in again with the login password, which makes the session fresh
/// (a 403 A-RA from the keys API asks for this). Returns false if refused.
export async function reauthenticate(email: string, password: string) {
	const result = await authClient.signIn.email({ email, password });
	return !result.error;
}
