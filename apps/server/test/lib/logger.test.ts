import { expect, test } from 'vitest';
import fastify from 'fastify';
import { loggerOptions, redactUrl } from '../../src/lib/logger';

test('redactUrl hides the reset token, invite and token query values', () => {
	expect(redactUrl('/reset-password/SECRET')).toBe(
		'/reset-password/[redacted]'
	);
	expect(redactUrl('/reset-password/SECRET?x=1')).toBe(
		'/reset-password/[redacted]?x=1'
	);
	expect(redactUrl('/register?invite=SECRET')).toBe(
		'/register?invite=[redacted]'
	);
	expect(
		redactUrl('/api/auth/verify-email?token=SECRET&callbackURL=%2F')
	).toBe('/api/auth/verify-email?token=[redacted]&callbackURL=%2F');
	expect(redactUrl('/api/v1/keys/me')).toBe('/api/v1/keys/me');
});

test('request logs carry no token', async () => {
	const lines: string[] = [];
	const app = fastify({
		logger: {
			...loggerOptions('info'),
			stream: { write: (line: string) => lines.push(line) },
		},
	});
	app.get('/*', async () => 'ok');
	await app.inject({ url: '/reset-password/TOKEN-ONE' });
	await app.inject({ url: '/register?invite=TOKEN-TWO' });
	const log = lines.join('');
	expect(log).toContain('/reset-password/[redacted]');
	expect(log).toContain('/register?invite=[redacted]');
	expect(log).not.toContain('TOKEN-ONE');
	expect(log).not.toContain('TOKEN-TWO');
});
