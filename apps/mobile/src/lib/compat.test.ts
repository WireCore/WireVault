import { beforeEach, expect, test, vi } from 'vitest';
import { checkCompat, compat, compareVersions, serverTooOld } from './compat';

vi.mock('expo-constants', () => ({
	default: { expoConfig: { version: '0.1.0' } },
}));

const instance = (minMobileVersion?: string) => ({
	registration: 'open' as const,
	mail: false,
	version: '0.3.0',
	minMobileVersion,
});

beforeEach(() =>
	Object.assign(compat, {
		server: null,
		min: null,
		tooOld: false,
		readOnly: false,
	})
);

test('compares versions number by number', () => {
	expect(compareVersions('0.10.0', '0.9.1')).toBe(1);
	expect(compareVersions('0.1.0', '0.2.0')).toBe(-1);
	expect(compareVersions('1.0', '1.0.0')).toBe(0);
	expect(compareVersions('0.2.0-rc.1', '0.2.0')).toBe(0);
});

test('an app older than the server minimum is too old; an equal or newer one is not', () => {
	checkCompat(instance('0.2.0'));
	expect(compat).toEqual({
		server: '0.3.0',
		min: '0.2.0',
		tooOld: true,
		readOnly: false,
	});
	checkCompat(instance('0.1.0'));
	expect(compat.tooOld).toBe(false);
	checkCompat(instance('0.1.0'), '0.2.5');
	expect(compat.tooOld).toBe(false);
});

test('a server without a minimum (older than the app) never blocks it', () => {
	checkCompat({ registration: 'open', mail: false });
	expect(compat.tooOld).toBe(false);
	expect(compat.server).toBeNull();
});

test('a server without a version or below the first with mobile sessions is too old to connect', () => {
	expect(serverTooOld({ registration: 'open', mail: false })).toBe(true);
	expect(serverTooOld({ ...instance(), version: '0.0.9' })).toBe(true);
	expect(serverTooOld({ ...instance(), version: '0.1.0' })).toBe(false);
	expect(serverTooOld(instance())).toBe(false);
});

test('"Nur lesen" stays chosen while the app is too old', () => {
	checkCompat(instance('0.2.0'));
	compat.readOnly = true;
	checkCompat(instance('0.2.0'));
	expect(compat.readOnly).toBe(true);
	checkCompat(instance('0.1.0'));
	expect(compat.readOnly).toBe(false);
});
