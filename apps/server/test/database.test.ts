import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => vi.unstubAllEnvs());

test('database module refuses to load without DATABASE_URL', async () => {
	vi.stubEnv('DATABASE_URL', '');
	vi.stubEnv('DATABASE_URL_FILE', '');
	vi.resetModules();
	// A relative path, so the `database` alias (the mock) does not apply.
	await expect(import('../src/database')).rejects.toThrow(
		'DATABASE_URL is missing'
	);
});
