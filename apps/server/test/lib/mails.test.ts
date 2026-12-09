import { expect, test, vi } from 'vitest';

vi.mock('../../src/lib/mailer', () => ({
	// A mail server that never answers.
	sendMail: vi.fn(() => new Promise(() => {})),
}));
const { sendVerificationMail } = await import('../../src/lib/mails');

test('on sign-up a hanging mail server does not delay the answer', async () => {
	const outcome = await Promise.race([
		sendVerificationMail('a@x', 'en', 'http://x/v', true).then(
			() => 'returned'
		),
		new Promise((resolve) => setTimeout(() => resolve('hung'), 500)),
	]);
	expect(outcome).toBe('returned');
});

test('on sign-up a failing mail server is logged, not thrown', async () => {
	const { sendMail } = await import('../../src/lib/mailer');
	vi.mocked(sendMail).mockRejectedValueOnce(new Error('down'));
	await expect(
		sendVerificationMail('a@x', 'en', 'http://x/v', true)
	).resolves.toBeUndefined();
});

test('on an explicit request the error reaches the caller', async () => {
	const { sendMail } = await import('../../src/lib/mailer');
	vi.mocked(sendMail).mockRejectedValueOnce(new Error('down'));
	await expect(
		sendVerificationMail('a@x', 'en', 'http://x/v', false)
	).rejects.toThrow('down');
});
