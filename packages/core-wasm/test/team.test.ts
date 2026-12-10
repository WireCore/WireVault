import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';

const {
	hasKey,
	initSync,
	lockAll,
	newKeyPair,
	newSymmetricKey,
	setupAccount,
	unwrapMembershipKey,
	unwrapOrgKey,
	unwrapTeamKey,
	unwrapVaultKey,
	wrapMembershipKey,
	wrapOrgKey,
	wrapTeamKey,
	wrapVaultKey,
} = wasm;

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

test('membership -> team -> vault key chain with handles', () => {
	const user = setupAccount('u1', 1, 'correct horse battery');
	const membership = newKeyPair();
	const team = newKeyPair();
	const mw = wrapMembershipKey(
		membership.handle,
		user.publicKey,
		'u1',
		'o1',
		1
	);
	const membership2 = unwrapMembershipKey(user.keyHandle, mw, 'u1', 'o1', 1);

	const tw = wrapTeamKey(
		team.handle,
		membership.publicKey,
		't1',
		1,
		'member',
		'm1'
	);
	const team2 = unwrapTeamKey(membership2, tw, 't1', 1, 'member', 'm1');

	const vault = newSymmetricKey();
	const vw = wrapVaultKey(vault, team.publicKey, 'v1', 1);
	const vault2 = unwrapVaultKey(team2, vw, 'v1', 1);
	expect(hasKey(vault2)).toBe(true);
});

test('org -> team chain, wrong fields and domain mix-ups are rejected', () => {
	const org = newKeyPair();
	const team = newKeyPair();
	const tw = wrapTeamKey(team.handle, org.publicKey, 't1', 1, 'org', 'o1');
	expect(unwrapTeamKey(org.handle, tw, 't1', 1, 'org', 'o1')).toBeGreaterThan(
		0
	);
	for (const [t, k, ty, id] of [
		['t2', 1, 'org', 'o1'],
		['t1', 2, 'org', 'o1'],
		['t1', 1, 'member', 'o1'],
		['t1', 1, 'org', 'o2'],
	] as const) {
		expect(() => unwrapTeamKey(org.handle, tw, t, k, ty, id)).toThrow(
			'DECRYPT_FAILED'
		);
	}
	expect(() =>
		wrapTeamKey(team.handle, org.publicKey, 't1', 1, 'user', 'o1')
	).toThrow('INVALID_INPUT');
	// team <-> org: same ids on both sides
	expect(() => unwrapOrgKey(org.handle, tw, 't1', 1, 'o1')).toThrow(
		'DECRYPT_FAILED'
	);
	const ow = wrapOrgKey(team.handle, org.publicKey, 't1', 1, 'o1');
	expect(() => unwrapTeamKey(org.handle, ow, 't1', 1, 'org', 'o1')).toThrow(
		'DECRYPT_FAILED'
	);
});

test('lockAll invalidates the team handles', () => {
	const grantee = newKeyPair();
	const team = newKeyPair();
	const tw = wrapTeamKey(
		team.handle,
		grantee.publicKey,
		't1',
		1,
		'member',
		'm1'
	);
	const unwrapped = unwrapTeamKey(
		grantee.handle,
		tw,
		't1',
		1,
		'member',
		'm1'
	);
	lockAll();
	for (const h of [team.handle, unwrapped]) expect(hasKey(h)).toBe(false);
	expect(() =>
		wrapTeamKey(team.handle, grantee.publicKey, 't1', 1, 'member', 'm1')
	).toThrow('UNKNOWN_KEY_HANDLE');
	expect(() =>
		unwrapTeamKey(grantee.handle, tw, 't1', 1, 'member', 'm1')
	).toThrow('UNKNOWN_KEY_HANDLE');
});
