import { beforeEach, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';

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
	});
	prismaMock.userKeyWrap.findMany.mockResolvedValue([
		{
			id: 'w1',
			type: 'password',
			label: null,
			kdfSalt: Buffer.alloc(16, 1),
			kdfParams: { m: 65536, t: 3, p: 1 },
			envelope: 'wv1.xc20p.AAAA.BBBB',
			usedAt: null,
		},
	]);
	const response = await call('GET', '/api/v1/keys/me');
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({
		keyId: 1,
		algorithm: 'x25519',
		publicKey: b64(32),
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
		state: 'active',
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
		where: { userId: 'user-1', type: 'password' },
	});
});

test('PUT recovery replaces all recovery wraps', async () => {
	prismaMock.userKeys.findUnique.mockResolvedValue({ keyId: 1 });
	const response = await call('PUT', '/api/v1/keys/me/recovery', {
		payload: { recovery: body().recovery },
	});
	expect(response.statusCode).toBe(204);
	expect(prismaMock.userKeyWrap.deleteMany).toHaveBeenCalledWith({
		where: { userId: 'user-1', type: 'recovery_code' },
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
