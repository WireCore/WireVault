import { describe, expect, it } from 'vitest';
import { keyValueStore, localStorageShim } from './storage';

describe('keyValueStore', () => {
	it('keeps text and bytes as they were set', async () => {
		await keyValueStore.set('offline:a', '{"x":1}');
		await keyValueStore.set('offline:b', new Uint8Array([0, 1, 255]));
		expect(await keyValueStore.get('offline:a')).toBe('{"x":1}');
		expect(await keyValueStore.get('offline:b')).toEqual(
			new Uint8Array([0, 1, 255])
		);
		expect(await keyValueStore.get('missing')).toBeUndefined();
	});

	it('overwrites and deletes', async () => {
		await keyValueStore.set('k', 'one');
		await keyValueStore.set('k', 'two');
		expect(await keyValueStore.get('k')).toBe('two');
		await keyValueStore.delete('k');
		expect(await keyValueStore.get('k')).toBeUndefined();
	});

	it('lists only the keys with the prefix, also beyond ASCII', async () => {
		await keyValueStore.set('pending:ü1', '1');
		await keyValueStore.set('pending:😀', '2');
		await keyValueStore.set('pendingX', '3');
		await keyValueStore.set('other', '4');
		expect((await keyValueStore.keys('pending:')).sort()).toEqual([
			'pending:ü1',
			'pending:😀',
		]);
		// LIKE wildcards in a prefix are plain characters.
		await keyValueStore.set('a%b', '5');
		await keyValueStore.set('axb', '6');
		expect(await keyValueStore.keys('a%')).toEqual(['a%b']);
	});
});

describe('localStorageShim', () => {
	it('reads back what was written, synchronously, as text', () => {
		expect(localStorageShim.getItem('wirevault.autoLockMinutes')).toBe(
			null
		);
		localStorageShim.setItem('wirevault.autoLockMinutes', '30');
		expect(localStorageShim.getItem('wirevault.autoLockMinutes')).toBe(
			'30'
		);
		localStorageShim.removeItem('wirevault.autoLockMinutes');
		expect(localStorageShim.getItem('wirevault.autoLockMinutes')).toBe(
			null
		);
	});

	it('is apart from the key value store', async () => {
		localStorageShim.setItem('shared', 'local');
		expect(await keyValueStore.get('shared')).toBeUndefined();
		expect(await keyValueStore.keys('')).not.toContain('shared');
	});
});
