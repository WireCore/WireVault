import { expect, test } from 'vitest';
import { ipFamily, uaFamily } from '../../src/services/SecurityMailService';

const FIREFOX_LINUX = (v: number) =>
	`Mozilla/5.0 (X11; Linux x86_64; rv:${v}.0) Gecko/20100101 Firefox/${v}.0`;

test('a browser update is the same device family', () => {
	expect(uaFamily(FIREFOX_LINUX(130))).toBe('Firefox, Linux');
	expect(uaFamily(FIREFOX_LINUX(131))).toBe(uaFamily(FIREFOX_LINUX(130)));
});

test('browser and system tell families apart', () => {
	const chromeWin =
		'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
	const edgeWin = `${chromeWin} Edg/120.0`;
	expect(uaFamily(chromeWin)).toBe('Chrome, Windows');
	expect(uaFamily(edgeWin)).toBe('Edge, Windows');
	expect(uaFamily(chromeWin.replace('Windows NT 10.0', 'Macintosh'))).toBe(
		'Chrome, macOS'
	);
});

test('client apps are part of the family; no agent is empty', () => {
	expect(uaFamily(`WireVault desktop; ${FIREFOX_LINUX(1)}`)).toBe(
		'WireVault desktop, Firefox, Linux'
	);
	expect(uaFamily('WireVault CLI/0.1.0 (linux)')).toBe(
		'WireVault CLI, Linux'
	);
	expect(uaFamily(null)).toBe('');
	expect(uaFamily('curl/8')).toBe('');
});

test('IPv4 is a /24, IPv6 a /64, a mapped IPv4 an IPv4', () => {
	expect(ipFamily('203.0.113.77')).toBe('203.0.113.0/24');
	expect(ipFamily('203.0.113.1')).toBe(ipFamily('203.0.113.200'));
	expect(ipFamily('203.0.114.1')).not.toBe(ipFamily('203.0.113.1'));
	expect(ipFamily('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(
		'2001:db8:1:2::/64'
	);
	expect(ipFamily('2001:db8:1:2::1')).toBe(ipFamily('2001:db8:1:2:f::9'));
	expect(ipFamily('::ffff:203.0.113.5')).toBe('203.0.113.0/24');
	expect(ipFamily(null)).toBe('');
});
