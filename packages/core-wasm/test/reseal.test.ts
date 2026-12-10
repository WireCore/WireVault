import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const { hasKey, initSync, lockAll, newItem, newSymmetricKey, openItem } = wasm;

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

function sealed(key: number) {
	const item = newItem('login');
	item.title = 'Mail';
	return { item, envelope: wasm.sealItem(key, 'i1', 1, item) };
}

test('resealItemBlob: old key cannot open the result, new key can', () => {
	const oldKey = newSymmetricKey();
	const newKey = newSymmetricKey();
	const { item, envelope } = sealed(oldKey);
	const r = wasm.resealItemBlob(oldKey, newKey, envelope, 'i1', 1, 2, 1);
	expect(openItem(newKey, r, 'i1', 2, 1)).toEqual(item);
	expect(() => openItem(oldKey, r, 'i1', 2, 1)).toThrow('DECRYPT_FAILED');
	expect(() => openItem(newKey, r, 'i1', 1, 1)).toThrow('DECRYPT_FAILED');
});

test('resealItemBlob: wrong old key or version fails', () => {
	const oldKey = newSymmetricKey();
	const newKey = newSymmetricKey();
	const { envelope } = sealed(oldKey);
	expect(() =>
		wasm.resealItemBlob(newKey, newKey, envelope, 'i1', 1, 2, 1)
	).toThrow('DECRYPT_FAILED');
	expect(() =>
		wasm.resealItemBlob(oldKey, newKey, envelope, 'i1', 5, 6, 1)
	).toThrow('DECRYPT_FAILED');
});

test('lockAll invalidates the handles used by resealItemBlob', () => {
	const oldKey = newSymmetricKey();
	const newKey = newSymmetricKey();
	const { envelope } = sealed(oldKey);
	lockAll();
	expect(hasKey(oldKey)).toBe(false);
	expect(() =>
		wasm.resealItemBlob(oldKey, newKey, envelope, 'i1', 1, 2, 1)
	).toThrow('UNKNOWN_KEY_HANDLE');
});
