/// Backslash-escapes the characters the Wi-Fi QR format reserves.
const esc = (s: string) => s.replace(/[\\;,:"]/g, '\\$&');

/// The standard Wi-Fi QR payload. An open network (or `security` "nopass")
/// carries no password.
export function wifiPayload(
	ssid: string,
	password: string,
	security: string
): string {
	const type = security.trim().toUpperCase();
	const open = !password || type === 'NOPASS';
	const t = open ? 'nopass' : type === 'WEP' ? 'WEP' : 'WPA';
	return `WIFI:T:${t};S:${esc(ssid)};${open ? '' : `P:${esc(password)};`}H:false;;`;
}
