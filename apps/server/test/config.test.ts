import { describe, expect, test, vi } from 'vitest';
import { assertConfig } from '../src/lib/config';

const good = { publicUrl: 'https://v.example', secret: 'x'.repeat(32) };

describe('assertConfig', () => {
	test('accepts a complete configuration', () => {
		expect(() => assertConfig(good)).not.toThrow();
	});
	test('refuses a missing PUBLIC_URL', () => {
		expect(() => assertConfig({ ...good, publicUrl: undefined })).toThrow(
			/PUBLIC_URL/
		);
	});
	test('refuses a short BETTER_AUTH_SECRET', () => {
		expect(() => assertConfig({ ...good, secret: 'x'.repeat(31) })).toThrow(
			/BETTER_AUTH_SECRET/
		);
		expect(() => assertConfig({ ...good, secret: undefined })).toThrow(
			/BETTER_AUTH_SECRET/
		);
	});
	test('needs SMTP_FROM when SMTP_HOST is set', () => {
		expect(() => assertConfig({ ...good, smtpHost: 'smtp' })).toThrow(
			/SMTP_FROM/
		);
		expect(() =>
			assertConfig({ ...good, smtpHost: 'smtp', smtpFrom: 'a@b' })
		).not.toThrow();
	});
});

test('server refuses to start with REGISTRATION=sometimes', async () => {
	vi.resetModules();
	vi.stubEnv('REGISTRATION', 'sometimes');
	await expect(import('../src/globals')).rejects.toThrow(/REGISTRATION/);
	vi.unstubAllEnvs();
});
