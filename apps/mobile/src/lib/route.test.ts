import { expect, test } from 'vitest';
import { placeFor } from './route';

const base = {
	connection: 'connected' as const,
	tooOld: false,
	readOnly: false,
	vault: 'locked' as const,
};

test('only an unlocked vault of a connected app reaches the tabs', () => {
	expect(placeFor(base)).toBe('/unlock');
	expect(placeFor({ ...base, vault: 'unlocked' })).toBe('/vault');
	expect(placeFor({ ...base, vault: 'no-keys' })).toBe('/unlock');
});

test('without a session it is the connect screen, unlocked or not', () => {
	for (const connection of ['disconnected', 'expired'] as const)
		expect(placeFor({ ...base, connection, vault: 'unlocked' })).toBe(
			'/connect'
		);
});

test('a too old app shows M-Update until "Nur lesen"', () => {
	expect(placeFor({ ...base, tooOld: true })).toBe('/update');
	expect(placeFor({ ...base, tooOld: true, readOnly: true })).toBe('/unlock');
});
