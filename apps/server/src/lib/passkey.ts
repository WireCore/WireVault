/// How old the session may be for changes to key wraps and second factors.
export const FRESH_MS = 10 * 60 * 1000;

/// RP ID is the host, origin the bare origin: a trailing slash or a path in
/// `PUBLIC_URL` must not break the ceremonies.
export function passkeyOptions(publicUrl: string) {
	const url = new URL(publicUrl);
	return {
		rpID: url.hostname,
		rpName: 'WireVault',
		origin: url.origin,
		authenticatorSelection: { userVerification: 'required' as const },
	};
}
