import { afterEach, expect, test, vi } from 'vitest';

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

test('an unknown HIBP_MODE stops the start instead of falling back to online', async () => {
	vi.stubEnv('HIBP_MODE', 'ofline');
	await import('../../src/globals');
	const { envProblems } = await import('../../src/lib/env');
	expect(envProblems.join()).toMatch(/HIBP_MODE/);
});

test('an empty HIBP_MODE means online', async () => {
	vi.stubEnv('HIBP_MODE', '');
	const g = await import('../../src/globals');
	expect(g.HIBP_MODE).toBe('online');
});
