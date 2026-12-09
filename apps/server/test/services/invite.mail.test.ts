import { expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';

vi.stubEnv('SMTP_HOST', 'smtp.example.com');
vi.mock('../../src/lib/mails', () => ({ sendTemplatedMail: vi.fn() }));
const { create } = await import('../../src/services/InviteService');
const { sendTemplatedMail } = await import('../../src/lib/mails');

test('with SMTP and an address the invitation is mailed in the inviter locale', async () => {
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	prismaMock.user.findUnique.mockResolvedValue({ locale: 'de' });
	const result = await create('admin-1', 'bob@example.com');
	expect(result.mailed).toBe(true);
	expect(sendTemplatedMail).toHaveBeenCalledWith(
		'invitation',
		'bob@example.com',
		'de',
		{ invitelink: result.link }
	);
});

test('a failing mail server still returns the link', async () => {
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	prismaMock.user.findUnique.mockResolvedValue({ locale: 'en' });
	vi.mocked(sendTemplatedMail).mockRejectedValue(new Error('down'));
	const result = await create('admin-1', 'bob@example.com');
	expect(result.mailed).toBe(false);
	expect(result.link).toContain('/register?invite=');
});

test('without an address nothing is mailed', async () => {
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	const result = await create('admin-1');
	expect(result.mailed).toBe(false);
	expect(sendTemplatedMail).not.toHaveBeenCalled();
});
