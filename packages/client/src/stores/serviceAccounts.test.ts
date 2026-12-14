import { createHash, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { cryptoApi, setCryptoBackend } from '../crypto/cryptoApi';
import { createInProcessBackend } from '../crypto/inProcess';
import type * as Api from '../lib/serviceAccountApi';
import type { ServiceAccountDto } from '../lib/serviceAccountApi';
import { toB64 } from '../lib/vaultApi';

// Real crypto (the core's WASM in this thread); the server and the org key
// this client holds are fakes.
const api = vi.hoisted(() => ({
	createServiceAccount: vi.fn<typeof Api.createServiceAccount>(),
	createServiceToken: vi.fn<typeof Api.createServiceToken>(),
}));
const orgs = vi.hoisted(() => ({ openedOrgKey: vi.fn() }));
vi.mock('../lib/serviceAccountApi', () => api);
vi.mock('./orgs', () => ({ useOrgsStore: () => orgs }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));

import { createServiceAccount, createServiceToken } from './serviceAccounts';

const wasm = readFileSync(
	resolve(import.meta.dirname, '../../../core-wasm/pkg/core_bg.wasm')
);
setCryptoBackend(() => createInProcessBackend(wasm));

const vectors = JSON.parse(
	readFileSync(
		resolve(
			import.meta.dirname,
			'../../../../crates/core/tests/vectors/service-token.json'
		),
		'utf8'
	)
) as { tokens: Record<string, string>[] };
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));

let org: { handle: number; publicKey: Uint8Array };

beforeEach(async () => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	org = await cryptoApi.newKeyPair();
	orgs.openedOrgKey.mockReturnValue({
		handle: org.handle,
		keyId: 3,
		publicKey: toB64(org.publicKey),
		envelope: 'og',
	});
	api.createServiceAccount.mockResolvedValue({
		id: 'sa1',
		memberId: 'm9',
		name: 'CI',
	});
	api.createServiceToken.mockImplementation(
		async (_o, _a, body) => ({ id: body.tokenId }) as Api.ServiceTokenDto
	);
});

test('the token derivation matches the vectors: a vector token opens its sealed account key', async () => {
	for (const v of vectors.tokens) {
		const handle = await cryptoApi.openServiceToken(v.token, v.envelope);
		expect(await cryptoApi.publicKeyOf(handle)).toEqual(
			unhex(v.public_key_hex)
		);
	}
});

// Creates an account as the server would store it, from the create body.
async function created(): Promise<ServiceAccountDto> {
	await createServiceAccount('o1', 'CI');
	const body = api.createServiceAccount.mock.calls[0][1];
	return {
		id: 'sa1',
		memberId: 'm9',
		name: 'CI',
		createdAt: '',
		publicKey: body.publicKey,
		keyExposedAt: null,
		orgWrap: body.orgWrap,
		membershipKey: { keyId: 1, publicKey: body.membership.publicKey },
		tokens: [],
	};
}

test('creating an account sends public keys and wraps only, the account key wrapped to the held org key', async () => {
	const account = await created();
	const [orgId, body] = api.createServiceAccount.mock.calls[0];
	expect(orgId).toBe('o1');
	expect(body.name).toBe('CI');
	expect(body.orgWrap.orgKeyId).toBe(3);
	expect(body.orgWrap.envelope).toMatch(/^wv1\.x25519-xc20p\./);
	expect(body.membership.privateWrap).toMatch(/^wv1\.x25519-xc20p\./);
	expect(body.publicKey).not.toBe(body.membership.publicKey);
	// The org wrap opens with the org key to the listed account key.
	const opened = await cryptoApi.unwrapServiceAccountKey(
		org.handle,
		account.orgWrap!.envelope,
		'o1',
		3
	);
	expect(toB64(await cryptoApi.publicKeyOf(opened))).toBe(body.publicKey);
});

test('a token: the format, the auth key hash from an independent HKDF, the account key sealed to it, and the expiry', async () => {
	const account = await created();
	const expiresAt = new Date('2027-03-14T12:00:00.000Z');
	const token = await createServiceToken('o1', account, expiresAt, 'deploy');
	const [orgId, accountId, body] = api.createServiceToken.mock.calls[0];
	expect([orgId, accountId]).toEqual(['o1', 'sa1']);
	expect(token.startsWith(`wvs_${body.tokenId}_`)).toBe(true);
	expect(token.slice(41)).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(body.tokenId).toMatch(
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
	);
	expect(body.expiresAt).toBe('2027-03-14T12:00:00.000Z');
	expect(body.name).toBe('deploy');
	const authKey = hkdfSync(
		'sha256',
		Buffer.from(token.slice(41), 'base64url'),
		Buffer.alloc(0),
		'wirevault/service-token/auth/v1',
		32
	);
	expect(body.authKeyHash).toBe(
		createHash('sha256').update(Buffer.from(authKey)).digest('base64')
	);
	// The secret never reaches the server.
	expect(JSON.stringify(body)).not.toContain(token.slice(41));
	const opened = await cryptoApi.openServiceToken(token, body.wrappedKey);
	expect(toB64(await cryptoApi.publicKeyOf(opened))).toBe(account.publicKey);
});

test('no token without the org key the wrap names, or from a wrap to another account key', async () => {
	const account = await created();
	orgs.openedOrgKey.mockReturnValue(undefined);
	await expect(createServiceToken('o1', account, new Date())).rejects.toThrow(
		'SA_NO_ORG_KEY'
	);
	await expect(createServiceAccount('o1', 'CI')).rejects.toThrow(
		'SA_NO_ORG_KEY'
	);
	orgs.openedOrgKey.mockReturnValue({
		handle: org.handle,
		keyId: 4,
		publicKey: toB64(org.publicKey),
		envelope: 'og',
	});
	await expect(createServiceToken('o1', account, new Date())).rejects.toThrow(
		'SA_NO_WRAP'
	);
	await expect(
		createServiceToken('o1', { ...account, orgWrap: null }, new Date())
	).rejects.toThrow('SA_NO_WRAP');
	// The server swapped in another account's public key.
	orgs.openedOrgKey.mockReturnValue({
		handle: org.handle,
		keyId: 3,
		publicKey: toB64(org.publicKey),
		envelope: 'og',
	});
	await expect(
		createServiceToken(
			'o1',
			{ ...account, publicKey: toB64(new Uint8Array(32).fill(9)) },
			new Date()
		)
	).rejects.toThrow('SA_KEY_MISMATCH');
	expect(api.createServiceToken).not.toHaveBeenCalled();
});
