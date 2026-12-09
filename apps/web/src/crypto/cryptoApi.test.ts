import { expect, test, vi } from 'vitest';
import { createCryptoApi, cryptoApi } from './cryptoApi';

test('cryptoApi never returns a private key field', async () => {
	// The worker answers with what the WASM export gives: a handle, no key.
	const reply = {
		publicKey: new Uint8Array(32),
		password: { envelope: 'wv1.x' },
		recovery: [],
		keyHandle: 3,
	};
	const calls: object[] = [];
	const api = createCryptoApi(<T>(request: object) => {
		calls.push(request);
		return Promise.resolve(reply as T);
	});
	const result = await api.setupAccount('u1', 1, 'master');
	expect(result.keyHandle).toBe(3);
	expect(JSON.stringify(Object.keys(result))).not.toMatch(/private/i);
	expect(calls).toEqual([
		{ type: 'setupAccount', args: ['u1', 1, 'master'] },
	]);
});

test('lockAll does not start the worker when it was never started', async () => {
	const worker = vi.fn();
	vi.stubGlobal('Worker', worker);
	await cryptoApi.lockAll();
	expect(worker).not.toHaveBeenCalled();
});
