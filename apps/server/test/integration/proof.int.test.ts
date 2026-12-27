import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import {
	createChallenge,
	verifyProof,
} from '../../src/services/KeyProofService';
import { proofUser } from '../helpers/proof';

beforeEach(async () => {
	await prisma.sessionKeyProof.deleteMany();
	await prisma.userKeyWrap.deleteMany();
	await prisma.userKeys.deleteMany();
	await prisma.session.deleteMany();
	await prisma.user.deleteMany();
});

const user = () =>
	prisma.user.create({
		data: { id: 'u1', name: 'a', email: 'a@example.com' },
	});

test('deleting a session removes its SessionKeyProof', async () => {
	await user();
	await prisma.session.create({
		data: {
			id: 's1',
			token: 't1',
			userId: 'u1',
			expiresAt: new Date(Date.now() + 60_000),
		},
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: 's1', verifiedAt: new Date() },
	});
	await prisma.session.delete({ where: { id: 's1' } });
	expect(await prisma.sessionKeyProof.count()).toBe(0);
});

test('deleting a user removes its UserKeyWrap rows', async () => {
	await user();
	await prisma.userKeyWrap.create({
		data: {
			userId: 'u1',
			keyId: 1,
			type: 'password',
			kdfSalt: Buffer.alloc(16, 1),
			kdfParams: { m: 65536, t: 3, p: 1 },
			envelope: 'wv1.xc20p.AAAA.BBBB',
		},
	});
	await prisma.user.delete({ where: { id: 'u1' } });
	expect(await prisma.userKeyWrap.count()).toBe(0);
});

test('parallel proofs of one session all succeed (popup and background at unlock)', async () => {
	const keys = proofUser();
	await user();
	await prisma.userKeys.create({
		data: { userId: 'u1', publicKey: keys.userPublic },
	});
	for (let round = 0; round < 10; round++) {
		await prisma.session.deleteMany();
		await prisma.session.create({
			data: {
				id: 's1',
				token: 't1',
				userId: 'u1',
				expiresAt: new Date(Date.now() + 60_000),
			},
		});
		const challenges = await Promise.all(
			[1, 2, 3].map(() => createChallenge('u1', 's1'))
		);
		const results = await Promise.allSettled(
			challenges.map((c) =>
				verifyProof(
					'u1',
					's1',
					c.id,
					keys.userTag(
						Buffer.from(c.serverPublicKey).toString('base64'),
						Buffer.from(c.nonce).toString('base64')
					)
				)
			)
		);
		expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
		expect(
			await prisma.sessionKeyProof.findUnique({
				where: { sessionId: 's1' },
			})
		).toMatchObject({ keyId: 1 });
	}
});
