import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const { initSync, newSymmetricKey, openItemKey, sealItemKey } = wasm;

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('sealVaultKeyLink / openVaultKeyLink: the old key opens the new one as a handle', () => {
	const oldKey = newSymmetricKey();
	const newKey = newSymmetricKey();
	const link = wasm.sealVaultKeyLink(oldKey, newKey, 'v1', 1, 2);
	const opened = wasm.openVaultKeyLink(oldKey, link, 'v1', 1, 2);
	expect(typeof opened).toBe('number');
	expect(opened).not.toBe(newKey);
	// The opened handle is the same key: it opens what the new key sealed.
	const item = newSymmetricKey();
	const sealed = sealItemKey(newKey, item, 'v1', 2);
	expect(typeof openItemKey(opened, sealed, 'v1', 2)).toBe('number');
});

test('openVaultKeyLink fails with another old key, vault or version', () => {
	const oldKey = newSymmetricKey();
	const newKey = newSymmetricKey();
	const link = wasm.sealVaultKeyLink(oldKey, newKey, 'v1', 1, 2);
	expect(() => wasm.openVaultKeyLink(newKey, link, 'v1', 1, 2)).toThrow();
	expect(() => wasm.openVaultKeyLink(oldKey, link, 'v2', 1, 2)).toThrow();
	expect(() => wasm.openVaultKeyLink(oldKey, link, 'v1', 2, 2)).toThrow();
	expect(() => wasm.openVaultKeyLink(oldKey, link, 'v1', 1, 3)).toThrow();
});
