// TOTP timing: the code comes from the Rust core once per period; the
// countdown in between is plain arithmetic on the clock (RFC 6238, T0 = 0).

/// The period's number at `seconds` (Unix time): a new one, a new code.
export const totpWindow = (seconds: number, period: number) =>
	Math.floor(seconds / period);

/// Seconds until the next code (1 … period).
export const totpRemaining = (seconds: number, period: number) =>
	period - (Math.floor(seconds) % period);

/// "482 913": six digits in two groups of three, eight in two of four.
export function formatCode(code: string) {
	if (code.length < 6) return code;
	const half = Math.ceil(code.length / 2);
	return `${code.slice(0, half)} ${code.slice(half)}`;
}
