import { expect, test } from 'vitest';
import { wifiPayload } from './wifiQr';

test('a WPA network', () => {
	expect(wifiPayload('Home', 'secret', 'WPA')).toBe(
		'WIFI:T:WPA;S:Home;P:secret;H:false;;'
	);
	// Unknown or empty security falls back to WPA.
	expect(wifiPayload('Home', 'secret', '')).toBe(
		'WIFI:T:WPA;S:Home;P:secret;H:false;;'
	);
	expect(wifiPayload('Home', 'secret', 'wep')).toContain('T:WEP;');
});

test('backslash, semicolon, comma, colon and quote are escaped in SSID and password', () => {
	expect(wifiPayload('a\\b;c,d:e"f', 'p\\q;r,s:t"u', 'WPA')).toBe(
		'WIFI:T:WPA;S:a\\\\b\\;c\\,d\\:e\\"f;P:p\\\\q\\;r\\,s\\:t\\"u;H:false;;'
	);
});

test('an open network has no password part', () => {
	expect(wifiPayload('Cafe', '', 'nopass')).toBe(
		'WIFI:T:nopass;S:Cafe;H:false;;'
	);
	expect(wifiPayload('Cafe', '', 'WPA')).not.toContain('P:');
	expect(wifiPayload('Cafe', 'x', 'nopass')).not.toContain('P:');
});
