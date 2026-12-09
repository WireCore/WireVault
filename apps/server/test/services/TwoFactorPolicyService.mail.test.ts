import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs } from '../helpers/auth';

// Hoisted: the app (imported below) reads the variable on load.
vi.hoisted(() => (process.env.SMTP_HOST = 'smtp.example.com'));
vi.mock('../../src/lib/mails', () => ({ sendTemplatedMail: vi.fn() }));
const { sendTemplatedMail } = await import('../../src/lib/mails');

beforeEach(() => {
	vi.mocked(sendTemplatedMail).mockResolvedValue(undefined);
	loginAs('admin-1', { role: 'admin' });
});

test('reset-2fa mails the user in their language when SMTP is set, and survives a mail failure', async () => {
	prismaMock.user.findUnique.mockResolvedValue({
		id: 'u-1',
		email: 'bob@example.com',
		locale: 'de',
	});
	let response = await call('POST', '/api/v1/admin/users/u-1/reset-2fa');
	expect(response.statusCode).toBe(204);
	expect(sendTemplatedMail).toHaveBeenCalledWith(
		'two-factor-reset',
		'bob@example.com',
		'de',
		{}
	);

	prismaMock.user.findUnique.mockResolvedValue({
		id: 'u-1',
		email: 'bob@example.com',
		locale: 'de',
	});
	vi.mocked(sendTemplatedMail).mockRejectedValue(new Error('smtp down'));
	response = await call('POST', '/api/v1/admin/users/u-1/reset-2fa');
	expect(response.statusCode).toBe(204);
});
