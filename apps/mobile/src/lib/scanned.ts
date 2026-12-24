import { totpFromQr } from './editing';

/// A TOTP secret scanned for the editor (M-QR from M-Neu, M-Bearbeiten or
/// M-Typauswahl), handed over in memory: never as a route parameter, which
/// a link could set and the navigation state would keep.
export const scanned = {
	// Set by the screen that opens the scanner; the scanner then takes only
	// TOTP secrets.
	wanted: false,
	totp: null as string | null,
};

/// The scanner's code: true if it was a TOTP secret and is now waiting.
export function takeTotp(data: string) {
	const secret = totpFromQr(data);
	if (!secret) return false;
	scanned.totp = secret;
	scanned.wanted = false;
	return true;
}

/// The waiting secret, once.
export function scannedTotp() {
	const secret = scanned.totp;
	scanned.totp = null;
	return secret;
}
