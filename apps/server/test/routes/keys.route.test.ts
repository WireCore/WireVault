import { beforeEach, expect, test } from 'vitest';
import prismaMock, { proofAs } from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';
import { proofUser } from '../helpers/proof';

const b64 = (bytes: number, fill = 1) =>
	Buffer.alloc(bytes, fill).toString('base64');

const wrap = (label?: string) => ({
	kdfSalt: b64(16),
	kdfParams: { m: 65536, t: 3, p: 1 },
	envelope: 'wv1.xc20p.AAAA.BBBB',
	...(label ? { label } : {}),
});
const body = (overrides: Record<string, unknown> = {}) => ({
	publicKey: b64(32),
	password: wrap(),
	recovery: Array.from({ length: 8 }, (_, i) => wrap(`CODE${i}`)),
	...overrides,
});

beforeEach(() => {
	loginAs('user-1');
	prismaMock.userKeys.create.mockReset();
	prismaMock.userKeyWrap.createMany.mockReset();
	prismaMock.userKeyWrap.deleteMany.mockReset();
	prismaMock.userKeyWrap.updateMany.mockReset();
	prismaMock.userKeys.findUnique.mockReset();
	prismaMock.userKeyWrap.findMany.mockReset();
	prismaMock.inactiveUserKey.findMany.mockReset();
	prismaMock.inactiveUserKey.findMany.mockResolvedValue([]);
	// Wrap changes need the proof (of key 1); the proof tests below start
	// without it. Other raw queries are the locked key row (`lockUserKey`).
	prismaMock.$queryRaw.mockReset();
	proofAs(1, [{ keyId: 1 }]);
});

test('GET keys/me without keys → 404 K-NF', async () => {
	prismaMock.userKeys.findUnique.mockResolvedValue(null);
	const response = await call('GET', '/api/v1/keys/me');
	expect(response.statusCode).toBe(404);
	expect(response.json().code).toBe('K-NF');
});

test('GET keys/me returns the active wraps only', async () => {
	prismaMock.userKeys.findUnique.mockResolvedValue({
		userId: 'user-1',
		keyId: 1,
		algorithm: 'x25519',
		publicKey: Buffer.alloc(32, 1),
		dataKeyWrap: null,
	});
	prismaMock.userKeyWrap.findMany.mockResolvedValue([
		{
			id: 'w1',
			type: 'password',
			label: null,
			kdfSalt: Buffer.alloc(16, 1),
			kdfParams: { m: 65536, t: 3, p: 1 },
			envelope: 'wv1.xc20p.AAAA.BBBB',
			state: 'active',
			usedAt: null,
		},
	]);
	const response = await call('GET', '/api/v1/keys/me');
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({
		keyId: 1,
		algorithm: 'x25519',
		publicKey: b64(32),
		dataKeyWrap: null,
		pending: null,
		sealed: [],
		wraps: [
			{
				id: 'w1',
				type: 'password',
				label: null,
				kdfSalt: b64(16),
				kdfParams: { m: 65536, t: 3, p: 1 },
				envelope: 'wv1.xc20p.AAAA.BBBB',
				usedAt: null,
			},
		],
	});
	expect(prismaMock.userKeyWrap.findMany.mock.calls[0][0].where).toEqual({
		userId: 'user-1',
		type: { not: 'emergency' },
		state: { in: ['active', 'sealed'] },
	});
});

test('POST keys/me stores public key, password wrap and exactly 8 recovery wraps', async () => {
	const response = await call('POST', '/api/v1/keys/me', { payload: body() });
	expect(response.statusCode).toBe(201);
	expect(prismaMock.userKeys.create.mock.calls[0][0].data).toMatchObject({
		userId: 'user-1',
	});
	const { data } = prismaMock.userKeyWrap.createMany.mock.calls[0][0] as {
		data: { type: string }[];
	};
	expect(data).toHaveLength(9);
	expect(data.filter((w) => w.type === 'password')).toHaveLength(1);
	expect(data.filter((w) => w.type === 'recovery_code')).toHaveLength(8);
});

test('POST keys/me twice → 409 K-EX (unique violation mapped, not 500)', async () => {
	prismaMock.userKeys.create.mockRejectedValue(
		Object.assign(new Error('unique'), { code: 'P2002' })
	);
	const response = await call('POST', '/api/v1/keys/me', { payload: body() });
	expect(response.statusCode).toBe(409);
	expect(response.json().code).toBe('K-EX');
});

test('recovery must have exactly 8 entries; publicKey must be 32 bytes; envelope must match wv1 pattern', async () => {
	const bad = [
		body({ recovery: body().recovery.slice(0, 7) }),
		body({ recovery: [...body().recovery, wrap('X')] }),
		body({ publicKey: b64(31) }),
		body({ password: { ...wrap(), kdfSalt: b64(15) } }),
		body({ password: { ...wrap(), envelope: 'nope' } }),
		body({
			recovery: body().recovery.map((w) => ({ ...w, label: undefined })),
		}),
	];
	for (const payload of bad) {
		const response = await call('POST', '/api/v1/keys/me', { payload });
		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('V-IP');
	}
	expect(prismaMock.userKeys.create).not.toHaveBeenCalled();
});

test('kdfParams outside bounds → 400 V-IP', async () => {
	for (const kdfParams of [
		{ m: 19455, t: 3, p: 1 },
		{ m: 262145, t: 3, p: 1 },
		{ m: 65536, t: 1, p: 1 },
		{ m: 65536, t: 11, p: 1 },
		{ m: 65536, t: 3, p: 0 },
		{ m: 65536, t: 3, p: 9 },
	]) {
		const response = await call('POST', '/api/v1/keys/me', {
			payload: body({ password: { ...wrap(), kdfParams } }),
		});
		expect(response.statusCode, JSON.stringify(kdfParams)).toBe(400);
		expect(response.json().code).toBe('V-IP');
	}
	expect(prismaMock.userKeys.create).not.toHaveBeenCalled();
});

test('PUT password with a stale session (> 10 min) → 403 A-RA, fresh → 204', async () => {
	prismaMock.userKeys.findUnique.mockResolvedValue({ keyId: 1 });
	loginAs('user-1', { sessionAgeMs: 11 * 60 * 1000 });
	let response = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('A-RA');

	loginAs('user-1');
	response = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(response.statusCode).toBe(204);
	expect(prismaMock.userKeyWrap.deleteMany).toHaveBeenCalledWith({
		where: {
			userId: 'user-1',
			type: 'password',
			keyId: 1,
			state: { in: ['active', 'used'] },
		},
	});
});

test('PUT recovery replaces all recovery wraps', async () => {
	prismaMock.userKeys.findUnique.mockResolvedValue({ keyId: 1 });
	const response = await call('PUT', '/api/v1/keys/me/recovery', {
		payload: { recovery: body().recovery },
	});
	expect(response.statusCode).toBe(204);
	expect(prismaMock.userKeyWrap.deleteMany).toHaveBeenCalledWith({
		where: {
			userId: 'user-1',
			type: 'recovery_code',
			keyId: 1,
			state: { in: ['active', 'used'] },
		},
	});
	expect(
		prismaMock.userKeyWrap.createMany.mock.calls[0][0].data
	).toHaveLength(8);

	const short = await call('PUT', '/api/v1/keys/me/recovery', {
		payload: { recovery: body().recovery.slice(0, 3) },
	});
	expect(short.statusCode).toBe(400);
});

test('mark recovery used only for own wrap', async () => {
	prismaMock.userKeyWrap.updateMany.mockResolvedValueOnce({ count: 1 });
	let response = await call('POST', '/api/v1/keys/me/recovery/w1/used');
	expect(response.statusCode).toBe(204);
	expect(
		prismaMock.userKeyWrap.updateMany.mock.calls[0][0].where
	).toMatchObject({
		id: 'w1',
		userId: 'user-1',
		type: 'recovery_code',
		state: 'active',
	});
	// Spent for good: the wrap leaves GET keys/me.
	expect(
		prismaMock.userKeyWrap.updateMany.mock.calls[0][0].data
	).toMatchObject({ state: 'used', usedAt: expect.any(Date) });

	prismaMock.userKeyWrap.updateMany.mockResolvedValueOnce({ count: 0 });
	response = await call('POST', '/api/v1/keys/me/recovery/w2/used');
	expect(response.statusCode).toBe(404);
	expect(response.json().code).toBe('K-NF');
});

test('another user cannot read my keys', async () => {
	prismaMock.userKeys.findUnique.mockResolvedValue(null);
	loginAs('user-2');
	await call('GET', '/api/v1/keys/me');
	expect(prismaMock.userKeys.findUnique).toHaveBeenCalledWith({
		where: { userId: 'user-2' },
	});
	logout();
	expect((await call('GET', '/api/v1/keys/me')).statusCode).toBe(401);
});

// --- Proof of possession ---

const { userPublic, userTag } = proofUser();

type Challenge = { sessionId: string; tagHash: Buffer; expiresAt: Date };
let challenges: Map<string, Challenge>;
let proofs: Map<string, unknown>;

function fakeProofStore() {
	challenges = new Map();
	proofs = new Map();
	let n = 0;
	prismaMock.userKeys.findUnique.mockResolvedValue({
		keyId: 1,
		publicKey: userPublic,
	});
	prismaMock.keyChallenge.create.mockImplementation(
		async ({ data }: { data: Challenge }) => {
			const id = `c${++n}`;
			challenges.set(id, data);
			return { id };
		}
	);
	prismaMock.keyChallenge.findUnique.mockImplementation(
		async ({ where }: { where: { id: string } }) => {
			const found = challenges.get(where.id);
			return found ? { id: where.id, ...found } : null;
		}
	);
	prismaMock.keyChallenge.deleteMany.mockImplementation(
		async ({
			where,
		}: {
			where: {
				id?: string;
				sessionId?: string;
				expiresAt?: { lt: Date };
			};
		}) => {
			let count = 0;
			for (const [id, c] of challenges) {
				if (
					(where.id === id &&
						(where.sessionId === undefined ||
							where.sessionId === c.sessionId)) ||
					(where.expiresAt && c.expiresAt < where.expiresAt.lt)
				) {
					challenges.delete(id);
					count++;
				}
			}
			return { count };
		}
	);
	prismaMock.$queryRaw.mockImplementation(
		async (sql: TemplateStringsArray, ...values: unknown[]) => {
			if (!sql.join('').includes('SessionKeyProof'))
				return [{ keyId: 1 }];
			const proof = proofs.get(values[1] as string) as
				{ keyId: number } | undefined;
			return proof ? [{ keyId: proof.keyId, activeKeyId: 1 }] : [];
		}
	);
	// `verifyProof` writes the proof with one INSERT … ON DUPLICATE KEY
	// UPDATE: sessionId, verifiedAt, keyId.
	prismaMock.$executeRaw.mockImplementation(
		async (sql: TemplateStringsArray, ...values: unknown[]) => {
			if (!sql.join('').includes('SessionKeyProof')) return 0;
			const [sessionId, verifiedAt, keyId] = values as [
				string,
				Date,
				number,
			];
			proofs.set(sessionId, { sessionId, verifiedAt, keyId });
			return 1;
		}
	);
}

async function challenge() {
	const response = await call('POST', '/api/v1/keys/me/proof/challenge');
	expect(response.statusCode).toBe(201);
	return response.json<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>();
}

const prove = (id: string, tag: string) =>
	call('POST', '/api/v1/keys/me/proof', { payload: { id, tag } });

test('challenge without keys → 404 K-NF', async () => {
	fakeProofStore();
	prismaMock.userKeys.findUnique.mockResolvedValue(null);
	const response = await call('POST', '/api/v1/keys/me/proof/challenge');
	expect(response.statusCode).toBe(404);
	expect(response.json().code).toBe('K-NF');
});

test('correct tag → 204, then PUT keys/me/password with fresh session → 204', async () => {
	fakeProofStore();
	const before = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(before.json().code).toBe('K-PR');

	const c = await challenge();
	expect(
		(await prove(c.id, userTag(c.serverPublicKey, c.nonce))).statusCode
	).toBe(204);
	const after = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(after.statusCode).toBe(204);
});

test('PUT password after a key switch since the proof → 403 K-PR, nothing replaced', async () => {
	// The proof is of key 1, the locked key row already says 2.
	proofAs(1, [{ keyId: 2 }], 1);
	const response = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('K-PR');
	expect(prismaMock.userKeyWrap.deleteMany).not.toHaveBeenCalled();
	expect(prismaMock.userKeyWrap.createMany).not.toHaveBeenCalled();
});

test('a proof of an older key id no longer counts → 403 K-PR', async () => {
	proofAs(1, [{ keyId: 2 }], 2);
	const response = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('K-PR');
});

test('PUT password / PUT recovery / POST used without proof → 403 K-PR', async () => {
	proofAs(null);
	for (const [method, url, payload] of [
		['PUT', '/api/v1/keys/me/password', { password: wrap() }],
		['PUT', '/api/v1/keys/me/recovery', { recovery: body().recovery }],
		['POST', '/api/v1/keys/me/recovery/w1/used', undefined],
	] as const) {
		const response = await call(method, url, { payload });
		expect(response.statusCode, url).toBe(403);
		expect(response.json().code).toBe('K-PR');
	}
	expect(prismaMock.userKeyWrap.updateMany).not.toHaveBeenCalled();
	expect(prismaMock.userKeyWrap.deleteMany).not.toHaveBeenCalled();
});

test('wrong tag, expired challenge, challenge of another session, reused challenge → 403 K-PF', async () => {
	fakeProofStore();
	let c = await challenge();
	let response = await prove(c.id, Buffer.alloc(32, 7).toString('base64'));
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('K-PF');
	// A failed try burns the challenge: the right tag no longer works.
	response = await prove(c.id, userTag(c.serverPublicKey, c.nonce));
	expect(response.json().code).toBe('K-PF');

	c = await challenge();
	challenges.get(c.id)!.expiresAt = new Date(Date.now() - 1000);
	response = await prove(c.id, userTag(c.serverPublicKey, c.nonce));
	expect(response.json().code).toBe('K-PF');

	c = await challenge();
	loginAs('user-1', { sessionId: 'session-2' });
	response = await prove(c.id, userTag(c.serverPublicKey, c.nonce));
	expect(response.json().code).toBe('K-PF');
	expect(proofs.size).toBe(0);

	loginAs('user-1');
	c = await challenge();
	const tag = userTag(c.serverPublicKey, c.nonce);
	expect((await prove(c.id, tag)).statusCode).toBe(204);
	expect((await prove(c.id, tag)).json().code).toBe('K-PF');

	expect((await prove('nope', tag)).json().code).toBe('K-PF');
});

test('a challenge id from another session is not consumed', async () => {
	fakeProofStore();
	const c = await challenge();
	loginAs('user-1', { sessionId: 'session-2' });
	const tag = userTag(c.serverPublicKey, c.nonce);
	expect((await prove(c.id, tag)).json().code).toBe('K-PF');
	expect(challenges.has(c.id)).toBe(true);
	loginAs('user-1');
	expect((await prove(c.id, tag)).statusCode).toBe(204);
});

test('proof belongs to the session: a second session of the same user has none', async () => {
	fakeProofStore();
	const c = await challenge();
	await prove(c.id, userTag(c.serverPublicKey, c.nonce));
	expect([...proofs.keys()]).toEqual(['session-1']);

	loginAs('user-1', { sessionId: 'session-2' });
	const response = await call('PUT', '/api/v1/keys/me/password', {
		payload: { password: wrap() },
	});
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('K-PR');
});

test('low-order user public key → 403 K-PF, not 500', async () => {
	fakeProofStore();
	prismaMock.userKeys.findUnique.mockResolvedValue({
		keyId: 1,
		publicKey: Buffer.alloc(32, 0),
	});
	const response = await call('POST', '/api/v1/keys/me/proof/challenge');
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('K-PF');
});

test('expired challenges are swept when a new one is made', async () => {
	fakeProofStore();
	const old = await challenge();
	challenges.get(old.id)!.expiresAt = new Date(Date.now() - 1000);
	await challenge();
	expect(challenges.has(old.id)).toBe(false);
});
