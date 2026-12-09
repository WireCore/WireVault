export const VERIFY_MAX = 5;
export const VERIFY_WINDOW_MS = 60_000;

// shortcut: in memory like better-auth's own rate limit, so it resets on
// restart and is per process; upgrade when the server runs more than one.
const attempts = new Map<string, number[]>();

/// Counts a verify attempt of `userId`; false once the account used up its
/// 5 per minute.
export function takeVerifyAttempt(userId: string, now = Date.now()): boolean {
	const recent = (attempts.get(userId) ?? []).filter(
		(t) => now - t < VERIFY_WINDOW_MS
	);
	if (recent.length >= VERIFY_MAX) {
		attempts.set(userId, recent);
		return false;
	}
	attempts.set(userId, [...recent, now]);
	return true;
}
