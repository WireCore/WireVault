import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { auth, loginAs } from '../helpers/auth';

// Hoisted: the app (imported below) reads the variable on load.
vi.hoisted(() => (process.env.SMTP_HOST = 'smtp.example.com'));
vi.mock('../../src/lib/mails', () => ({ sendTemplatedMail: vi.fn() }));
const { onResetPassword } =
	await import('../../src/services/PasswordResetService');
const { sendTemplatedMail } = await import('../../src/lib/mails');

beforeEach(() => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.user.findUnique.mockResolvedValue({
		email: 'bob@example.com',
		locale: 'de',
	});
	auth.api.requestPasswordReset.mockImplementation(async () => {
		await onResetPassword({
			user: { email: 'bob@example.com', locale: 'de' },
			token: 'tok123',
		});
		return { status: true };
	});
});

test('POST invites with SMTP sends the invitation template and returns mailed=true', async () => {
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	const response = await call('POST', '/api/v1/admin/invites', {
		payload: { email: 'bob@example.com' },
	});
	expect(response.json().mailed).toBe(true);
	expect(sendTemplatedMail).toHaveBeenCalledWith(
		'invitation',
		'bob@example.com',
		'de',
		{ invitelink: response.json().link }
	);
});

test('password-reset mails the link when SMTP is set', async () => {
	const response = await call(
		'POST',
		'/api/v1/admin/users/u-1/password-reset'
	);
	expect(response.json()).toEqual({
		link: 'https://vault.example.com/reset-password/tok123',
		mailed: true,
	});
	expect(sendTemplatedMail).toHaveBeenCalledWith(
		'password-reset',
		'bob@example.com',
		'de',
		{ resetlink: 'https://vault.example.com/reset-password/tok123' }
	);
});

test('password-reset still returns the link when the mail fails', async () => {
	vi.mocked(sendTemplatedMail).mockRejectedValue(new Error('down'));
	const response = await call(
		'POST',
		'/api/v1/admin/users/u-1/password-reset'
	);
	expect(response.json().mailed).toBe(false);
	expect(response.json().link).toContain('/reset-password/tok123');
});

test('self-service reset with SMTP mails the account', async () => {
	await onResetPassword({
		user: { email: 'bob@example.com', locale: 'en' },
		token: 't',
	});
	expect(sendTemplatedMail).toHaveBeenCalledOnce();
});
