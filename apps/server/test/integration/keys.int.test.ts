import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import { proofUser } from '../helpers/proof';

const b64 = (bytes: number) => Buffer.alloc(bytes, 1).toString('base64');
const wrap = (label?: string) => ({
	kdfSalt: b64(16),
	kdfParams: { m: 65536, t: 3, p: 1 },
	envelope: 'wv1.xc20p.AAAA.BBBB',
	...(label ? { label } : {}),
});
const payload = () => ({
	publicKey: b64(32),
	password: wrap(),
	recovery: Array.from({ length: 8 }, (_, i) => wrap(`CODE${i}`)),
});

beforeEach(async () => {
	await prisma.userKeyWrap.deleteMany();
	await prisma.userKeys.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

test('parallel POST keys/me: exactly one 201, the rest 409 K-EX, never 500', async () => {
	const signUp = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: '10.8.0.1',
		payload: {
			name: 'a',
			email: 'a@example.com',
			password: 'correct horse',
		},
	});
	expect(signUp.statusCode).toBe(200);
	const cookie = signUp.cookies.map((c) => `${c.name}=${c.value}`).join('; ');

	const responses = await Promise.all(
		Array.from({ length: 4 }, () =>
			call('POST', '/api/v1/keys/me', {
				headers: { cookie },
				payload: payload(),
			})
		)
	);
	expect(responses.map((r) => r.statusCode).sort()).toEqual([
		201, 409, 409, 409,
	]);
	for (const r of responses.filter((r) => r.statusCode === 409)) {
		expect(r.json().code).toBe('K-EX');
	}
	// Only the winner's wraps exist: 1 password + 8 recovery.
	expect(await prisma.userKeyWrap.count()).toBe(9);

	const mine = await call('GET', '/api/v1/keys/me', { headers: { cookie } });
	expect(mine.statusCode).toBe(200);
	expect(mine.json().wraps).toHaveLength(9);
});

test('a recovery wrap marked as used disappears from GET and cannot be marked again', async () => {
	const signUp = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: '10.8.1.1',
		payload: {
			name: 'a',
			email: 'a@example.com',
			password: 'correct horse',
		},
	});
	const cookie = signUp.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
	const { userPublic, userTag } = proofUser();
	await call('POST', '/api/v1/keys/me', {
		headers: { cookie },
		payload: { ...payload(), publicKey: userPublic.toString('base64') },
	});
	// Marking a code as used needs the possession proof.
	const challenge = (
		await call('POST', '/api/v1/keys/me/proof/challenge', {
			headers: { cookie },
		})
	).json<{ id: string; serverPublicKey: string; nonce: string }>();
	const proof = await call('POST', '/api/v1/keys/me/proof', {
		headers: { cookie },
		payload: {
			id: challenge.id,
			tag: userTag(challenge.serverPublicKey, challenge.nonce),
		},
	});
	expect(proof.statusCode).toBe(204);
	type Keys = { wraps: { id: string; type: string }[] };
	const before = (
		await call('GET', '/api/v1/keys/me', { headers: { cookie } })
	).json<Keys>();
	const id = before.wraps.find((w) => w.type === 'recovery_code')!.id;

	const mark = () =>
		call('POST', `/api/v1/keys/me/recovery/${id}/used`, {
			headers: { cookie },
		});
	expect((await mark()).statusCode).toBe(204);

	const after = (
		await call('GET', '/api/v1/keys/me', { headers: { cookie } })
	).json<Keys>();
	expect(after.wraps).toHaveLength(before.wraps.length - 1);
	expect(after.wraps.map((w) => w.id)).not.toContain(id);
	const again = await mark();
	expect(again.statusCode).toBe(404);
	expect(again.json().code).toBe('K-NF');
});
