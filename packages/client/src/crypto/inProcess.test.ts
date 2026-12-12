import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { createCryptoApi } from './cryptoApi';
import { createInProcessBackend } from './inProcess';

const wasm = readFileSync(
	resolve(import.meta.dirname, '../../../core-wasm/pkg/core_bg.wasm')
);

test('the in-process backend answers the worker requests in this thread, plus the host extras', async () => {
	const call = createInProcessBackend(wasm, {
		twice: (n: number) => n * 2,
	});
	const api = createCryptoApi(call);
	const account = await api.setupAccount('u1', 1, 'correct horse battery');
	expect(await api.publicKeyOf(account.keyHandle)).toEqual(account.publicKey);
	expect(await call({ type: 'twice', args: [21] })).toBe(42);
	// Errors keep the core's error code, as from the worker.
	await expect(api.publicKeyOf(999_999)).rejects.toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
	await expect(call({ type: 'nope', args: [] })).rejects.toThrow(
		'unknown request nope'
	);
	// Only own keys: nothing from the object prototype.
	await expect(call({ type: 'toString', args: [] })).rejects.toThrow(
		'unknown request toString'
	);
	await api.lockAll();
});
