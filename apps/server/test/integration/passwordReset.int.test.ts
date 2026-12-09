import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { createLink } from '../../src/services/PasswordResetService';
import { call } from '../helpers/app';

beforeEach(async () => {
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

test('the real better-auth hands the admin a reset link; self-service stays silent', async () => {
	const signUp = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: '10.9.0.1',
		payload: {
			name: 'a',
			email: 'a@example.com',
			password: 'correct horse',
		},
	});
	expect(signUp.statusCode).toBe(200);
	const user = await prisma.user.findFirstOrThrow();

	const { link, mailed } = await createLink(user.id);
	expect(mailed).toBe(false);
	const token = link.split('/reset-password/')[1];
	expect(
		await prisma.verification.findFirst({
			where: { identifier: `reset-password:${token}` },
		})
	).not.toBeNull();

	// Same answer for a known and an unknown address, no link anywhere.
	const answers = [];
	for (const [i, email] of ['a@example.com', 'x@example.com'].entries()) {
		const response = await call(
			'POST',
			'/api/auth/request-password-reset',
			{
				remoteAddress: `10.9.1.${i + 1}`,
				payload: { email },
			}
		);
		answers.push([response.statusCode, response.json()]);
	}
	expect(answers[0]).toEqual(answers[1]);
	expect(answers[0][0]).toBe(200);
});

test('a password reset ends the account sessions', async () => {
	const signUp = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: '10.9.2.1',
		payload: {
			name: 'a',
			email: 'a@example.com',
			password: 'correct horse',
		},
	});
	expect(signUp.statusCode).toBe(200);
	const user = await prisma.user.findFirstOrThrow();
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(1);

	const { link } = await createLink(user.id);
	const token = link.split('/reset-password/')[1];
	const reset = await call('POST', '/api/auth/reset-password', {
		remoteAddress: '10.9.2.2',
		payload: { token, newPassword: 'another horse' },
	});
	expect(reset.statusCode).toBe(200);
	expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
});
