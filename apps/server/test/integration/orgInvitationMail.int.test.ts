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
import { cookies } from '../helpers/authFlow';

const credentials = { email: 'a@example.com', password: 'correct horse' };

beforeEach(async () => {
	await prisma.organization.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

test('an invitation mail is sent with SMTP and contains /invite/org/<id>', async () => {
	await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: '10.10.0.1',
		payload: { name: 'a', ...credentials },
	});
	// With SMTP the address must be confirmed before a sign-in.
	await prisma.user.updateMany({ data: { emailVerified: true } });
	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: '10.10.0.2',
		payload: credentials,
	});
	const cookie = cookies(signedIn);
	// Organisation changes need the possession proof (K-PR).
	const { id } = await prisma.session.findFirstOrThrow({
		orderBy: { createdAt: 'desc' },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: id, verifiedAt: new Date() },
	});
	const org = await call('POST', '/api/auth/organization/create', {
		remoteAddress: '10.10.0.3',
		payload: { name: 'Acme', slug: 'acme' },
		headers: { cookie },
	});
	vi.mocked(sendMail).mockClear();

	const invited = await call('POST', '/api/auth/organization/invite-member', {
		remoteAddress: '10.10.0.4',
		payload: {
			email: 'bob@example.com',
			role: 'member',
			organizationId: org.json<{ id: string }>().id,
		},
		headers: { cookie },
	});

	expect(invited.statusCode).toBe(200);
	expect(sendMail).toHaveBeenCalledOnce();
	const [to, , html] = vi.mocked(sendMail).mock.calls[0];
	expect(to).toBe('bob@example.com');
	expect(html).toContain(
		`https://vault.example.com/invite/org/${invited.json<{ id: string }>().id}`
	);
});
