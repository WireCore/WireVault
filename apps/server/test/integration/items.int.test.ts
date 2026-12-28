import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import {
	deriveUserDataKey,
	initSync,
	newItem,
	newSymmetricKey,
	proveKeyPossession,
	publicKeyOf,
	sealItem,
	sealItemKey,
	sealUserData,
	sealVaultFolders,
	sealVaultName,
	setupAccount,
	wrapVaultKey,
} from '@wirevault/core-wasm';
import prisma from '../../src/database';
import { call } from '../helpers/app';

const uuid = (n: number) =>
	`0193a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const V = uuid(1);
const I = uuid(2);
const F = uuid(3);
const b64 = (bytes: number) => Buffer.alloc(bytes, 1).toString('base64');
const wrap = (label?: string) => ({
	kdfSalt: b64(16),
	kdfParams: { m: 65536, t: 3, p: 1 },
	envelope: 'wv1.xc20p.AAAA.BBBB',
	...(label ? { label } : {}),
});

beforeAll(() => {
	initSync({
		module: readFileSync(
			new URL(
				'../../../../packages/core-wasm/pkg/core_bg.wasm',
				import.meta.url
			)
		),
	});
});

beforeEach(async () => {
	await prisma.vault.deleteMany();
	await prisma.folder.deleteMany();
	await prisma.sessionKeyProof.deleteMany();
	await prisma.userKeyWrap.deleteMany();
	await prisma.userKeys.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

/// A signed-in user with keys and a verified possession proof.
async function unlockedUser(remoteAddress: string) {
	const signUp = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress,
		payload: {
			name: 'a',
			email: `${remoteAddress}@example.com`,
			password: 'correct horse',
		},
	});
	expect(signUp.statusCode).toBe(200);
	const userId = signUp.json<{ user: { id: string } }>().user.id;
	const headers = {
		cookie: signUp.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
	};
	const account = setupAccount(userId, 1, 'correct horse battery');
	const keys = await call('POST', '/api/v1/keys/me', {
		headers,
		payload: {
			publicKey: Buffer.from(account.publicKey).toString('base64'),
			password: wrap(),
			recovery: Array.from({ length: 8 }, (_, i) => wrap(`CODE${i}`)),
		},
	});
	expect(keys.statusCode).toBe(201);
	const challenge = (
		await call('POST', '/api/v1/keys/me/proof/challenge', { headers })
	).json<{ id: string; serverPublicKey: string; nonce: string }>();
	const tag = proveKeyPossession(
		account.keyHandle,
		Buffer.from(challenge.serverPublicKey, 'base64'),
		Buffer.from(challenge.nonce, 'base64')
	);
	const proof = await call('POST', '/api/v1/keys/me/proof', {
		headers,
		payload: { id: challenge.id, tag: Buffer.from(tag).toString('base64') },
	});
	expect(proof.statusCode).toBe(204);
	return { userId, headers, account };
}

const withIfMatch = (headers: object, revision: number) => ({
	...headers,
	'if-match': `"${revision}"`,
});

test('two concurrent PUTs with the same revision: exactly one 200, one 409', async () => {
	const { userId, headers, account } = await unlockedUser('10.9.0.1');
	const vk = newSymmetricKey();
	const ik = newSymmetricKey();
	const put = (title: string) => {
		const item = newItem('login');
		item.title = title;
		return call('PUT', `/api/v1/items/${I}`, {
			headers: withIfMatch(headers, 1),
			payload: { schemaVersion: 1, data: sealItem(ik, I, 1, item) },
		});
	};
	expect(
		(
			await call('POST', '/api/v1/vaults', {
				headers,
				payload: {
					id: V,
					name: sealVaultName(vk, V, 1, 'Private'),
					keyVersion: 1,
					grant: {
						envelope: wrapVaultKey(
							vk,
							publicKeyOf(account.keyHandle),
							V,
							1
						),
					},
				},
			})
		).statusCode
	).toBe(201);
	const first = newItem('login');
	const created = await call('POST', `/api/v1/vaults/${V}/items`, {
		headers,
		payload: {
			id: I,
			itemKey: sealItemKey(vk, ik, V, 1),
			itemKeyVersion: 1,
			vaultKeyVersion: 1,
			schemaVersion: 1,
			data: sealItem(ik, I, 1, first),
		},
	});
	expect(created.statusCode).toBe(201);

	const responses = await Promise.all([put('a'), put('b')]);
	expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
	const lost = responses.find((r) => r.statusCode === 409)!;
	expect(lost.json().code).toBe('S-CF');
	expect(lost.json().current.revision).toBe(2);
	expect(userId).toBeTruthy();
});

test('zero knowledge: no table contains the marker plaintexts', async () => {
	const { userId, headers, account } = await unlockedUser('10.9.0.2');
	const markers = {
		vault: 'ZK-VAULT-7f3a91',
		title: 'ZK-TITLE-5b02c4',
		user: 'ZK-USER-c81d6e',
		pass: 'ZK-PASS-94e0aa',
		folder: 'ZK-FOLDER-2d77b3',
		tag: 'ZK-TAG-e615f8',
	};
	const vk = newSymmetricKey();
	const ik = newSymmetricKey();
	const dk = deriveUserDataKey(account.keyHandle);

	const item = newItem('login');
	item.title = markers.title;
	for (const field of item.sections.flatMap((s) => s.fields)) {
		if (field.role === 'username') field.value = markers.user;
		if (field.role === 'password') field.value = markers.pass;
	}
	const body = JSON.stringify(item);
	expect(body).toContain(markers.user);
	expect(body).toContain(markers.pass);

	const ok = async (r: ReturnType<typeof call>) => {
		const response = await r;
		expect(response.statusCode).toBeLessThan(300);
	};
	await ok(
		call('POST', '/api/v1/vaults', {
			headers,
			payload: {
				id: V,
				name: sealVaultName(vk, V, 1, markers.vault),
				keyVersion: 1,
				grant: {
					envelope: wrapVaultKey(
						vk,
						publicKeyOf(account.keyHandle),
						V,
						1
					),
				},
			},
		})
	);
	await ok(
		call('POST', `/api/v1/vaults/${V}/items`, {
			headers,
			payload: {
				id: I,
				itemKey: sealItemKey(vk, ik, V, 1),
				itemKeyVersion: 1,
				vaultKeyVersion: 1,
				schemaVersion: 1,
				data: sealItem(ik, I, 1, item),
			},
		})
	);
	await ok(
		call('PUT', `/api/v1/vaults/${V}/folders`, {
			headers: withIfMatch(headers, 0),
			payload: {
				data: sealVaultFolders(vk, V, 1, {
					folders: [{ id: F, parentId: null, name: markers.folder }],
				}),
				keyVersion: 1,
			},
		})
	);
	await ok(
		call('PUT', `/api/v1/items/${I}/meta`, {
			headers,
			payload: {
				data: sealUserData(dk, 'item-meta', userId, I, {
					tags: [markers.tag],
				}),
			},
		})
	);
	// The item changes once so that history holds a copy as well.
	await ok(
		call('PUT', `/api/v1/items/${I}`, {
			headers: withIfMatch(headers, 1),
			payload: { schemaVersion: 1, data: sealItem(ik, I, 1, item) },
		})
	);

	const tables = (
		await prisma.$queryRawUnsafe<Record<string, string>[]>('SHOW TABLES')
	).map((row) => Object.values(row)[0]);
	let dump = '';
	for (const table of tables) {
		const rows = await prisma.$queryRawUnsafe(`SELECT * FROM \`${table}\``);
		dump += JSON.stringify(rows, (_k, v) =>
			typeof v === 'bigint' ? v.toString() : v
		);
	}
	// The dump is not empty: the sealed rows are in it.
	expect(dump).toContain('wv1.xc20p.');
	for (const marker of Object.values(markers)) {
		expect(dump).not.toContain(marker);
	}
});
