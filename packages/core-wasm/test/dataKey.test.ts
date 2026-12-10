import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const {
	deriveUserDataKey,
	hasKey,
	initSync,
	lockAll,
	openUserData,
	sealUserData,
	setupAccount,
	unwrapUserDataKey,
	wrapUserDataKey,
} = wasm;

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('derived data key sealed for a new account key still opens old data', () => {
	const old = setupAccount('u1', 1, 'old password old password');
	const fresh = setupAccount('u1', 2, 'new password new password');
	const oldDk = deriveUserDataKey(old.keyHandle);
	const sealed = sealUserData(oldDk, 'folder', 'u1', 'f1', { name: 'Work' });
	const w = wrapUserDataKey(oldDk, fresh.keyHandle, 'u1', 2);
	expect(w.startsWith('wv1.xc20p.')).toBe(true);
	const dk = unwrapUserDataKey(fresh.keyHandle, w, 'u1', 2);
	expect(openUserData(dk, 'folder', 'u1', 'f1', sealed)).toEqual({
		name: 'Work',
	});
	expect(() => unwrapUserDataKey(fresh.keyHandle, w, 'u1', 3)).toThrow(
		'DECRYPT_FAILED'
	);
	// Only the account private key makes a wrap that opens.
	expect(() => unwrapUserDataKey(old.keyHandle, w, 'u1', 2)).toThrow(
		'DECRYPT_FAILED'
	);
});

test('lockAll invalidates the data key handles', () => {
	const acc = setupAccount('u1', 1, 'old password old password');
	const dk = deriveUserDataKey(acc.keyHandle);
	const w = wrapUserDataKey(dk, acc.keyHandle, 'u1', 1);
	const back = unwrapUserDataKey(acc.keyHandle, w, 'u1', 1);
	lockAll();
	expect(hasKey(back)).toBe(false);
	expect(() => wrapUserDataKey(dk, acc.keyHandle, 'u1', 1)).toThrow();
});
