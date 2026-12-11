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

test('the organisation key calls reach the worker as handles and envelopes only', async () => {
	const calls: object[] = [];
	const api = createCryptoApi(<T>(request: object) => {
		calls.push(request);
		return Promise.resolve({
			handle: 4,
			publicKey: new Uint8Array(32),
		} as T);
	});
	const pair = await api.newKeyPair();
	expect(Object.keys(pair).sort()).toEqual(['handle', 'publicKey']);
	const pk = new Uint8Array(32).fill(7);
	await api.wrapMembershipKey(4, pk, 'u1', 'o1', 1);
	await api.unwrapMembershipKey(1, 'wv1.x', 'u1', 'o1', 1);
	await api.wrapOrgKey(5, pk, 'o1', 1, 'm1');
	await api.unwrapOrgKey(4, 'wv1.y', 'o1', 1, 'm1');
	await api.wrapTeamKey(6, pk, 't1', 1, 'org', 'o1');
	await api.unwrapTeamKey(4, 'wv1.z', 't1', 1, 'member', 'm1');
	await api.wrapMembershipRecovery(4, pk, 'o1', 1, 'm1', 1);
	await api.fingerprint(pk);
	expect(calls).toEqual([
		{ type: 'newKeyPair', args: [] },
		{ type: 'wrapMembershipKey', args: [4, pk, 'u1', 'o1', 1] },
		{ type: 'unwrapMembershipKey', args: [1, 'wv1.x', 'u1', 'o1', 1] },
		{ type: 'wrapOrgKey', args: [5, pk, 'o1', 1, 'm1'] },
		{ type: 'unwrapOrgKey', args: [4, 'wv1.y', 'o1', 1, 'm1'] },
		{ type: 'wrapTeamKey', args: [6, pk, 't1', 1, 'org', 'o1'] },
		{
			type: 'unwrapTeamKey',
			args: [4, 'wv1.z', 't1', 1, 'member', 'm1'],
		},
		{ type: 'wrapMembershipRecovery', args: [4, pk, 'o1', 1, 'm1', 1] },
		{ type: 'fingerprint', args: [pk] },
	]);
});
