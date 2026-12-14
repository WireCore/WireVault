import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { resetDatabase } from '../helpers/org';

/// The database guard on service tokens (phase 5, task 2): an automation
/// token (`kind` `token`) always has an expiry.

let userId: string;

beforeEach(async () => {
	await resetDatabase();
	userId = (
		await prisma.user.create({
			data: {
				id: randomUUID(),
				name: 'Automation',
				email: `automation-${randomUUID()}@service.invalid`,
				emailVerified: true,
			},
		})
	).id;
});

const token = (kind: string, expiresAt: Date | null) =>
	prisma.serviceToken.create({
		data: {
			userId,
			kind,
			tokenHash: new Uint8Array(randomBytes(32)),
			expiresAt,
		},
	});

test('a token row without expiresAt is refused by the database', async () => {
	await expect(token('token', null)).rejects.toThrow(
		/ServiceToken_token_expiry_check/
	);
	expect(await prisma.serviceToken.count()).toBe(0);
});

test('a token row with expiresAt, and api rows without, are stored', async () => {
	await token('token', new Date(Date.now() + 60_000));
	await token('api', null);
	expect(await prisma.serviceToken.count()).toBe(2);
});
