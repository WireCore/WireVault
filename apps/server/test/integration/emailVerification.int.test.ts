import { beforeEach, expect, test, vi } from 'vitest';

// SMTP is configured before anything reads the globals.
vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import { call } from '../helpers/app';

const credentials = { email: 'a@example.com', password: 'correct horse' };

beforeEach(async () => {
	vi.mocked(sendMail).mockClear();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

test('with SMTP, sign-up opens no session and sign-in waits for the mailed link', async () => {
	const signUp = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: '10.8.0.1',
		payload: { name: 'a', ...credentials },
	});
	expect(signUp.statusCode).toBe(200);
	expect(signUp.headers['set-cookie']).toBeUndefined();
	expect(await prisma.session.count()).toBe(0);

	await vi.waitFor(() => expect(sendMail).toHaveBeenCalledOnce());
	const html = vi.mocked(sendMail).mock.calls[0][2];
	const link = new URL(
		/https:\/\/[^\s"<]+verify-email[^\s"<]*/.exec(
			html.replaceAll('&amp;', '&')
		)![0]
	);
	// The link lands on the web app, not on a bare `{"status":true}`.
	expect(link.searchParams.get('callbackURL')).toBe(
		'https://vault.example.com/login?verified=1'
	);

	const refused = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: '10.8.0.2',
		payload: credentials,
	});
	expect(refused.statusCode).toBe(403);
	expect(refused.json().code).toBe('EMAIL_NOT_VERIFIED');
	expect(await prisma.session.count()).toBe(0);

	const verified = await call('GET', link.pathname + link.search, {
		remoteAddress: '10.8.0.3',
	});
	expect(verified.statusCode).toBe(302);
	expect(verified.headers.location).toBe(
		'https://vault.example.com/login?verified=1'
	);

	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: '10.8.0.4',
		payload: credentials,
	});
	expect(signedIn.statusCode).toBe(200);
});
