import { expect, test, vi } from 'vitest';

await vi.hoisted(async () => {
	const { mkdtempSync, writeFileSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const root = mkdtempSync(join(tmpdir(), 'wirevault-rl-'));
	writeFileSync(join(root, 'index.html'), '<div id="app"></div>');
	process.env.WEB_ROOT = root;
	process.env.RATE_LIMIT_MAX = '3';
	process.env.HIBP_MODE = 'off';
});

import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';

test('the global rate limit counts only /api/ calls: the web app and /health stay open', async () => {
	for (let i = 0; i < 6; i++) {
		expect((await call('GET', '/')).statusCode).toBe(200);
		expect((await call('GET', '/vault/123')).statusCode).toBe(200);
		expect((await call('GET', '/health')).statusCode).toBe(200);
	}
	prismaMock.user.count.mockResolvedValue(1);
	prismaMock.instanceSetting.findMany.mockResolvedValue([]);
	for (let i = 0; i < 3; i++) {
		expect((await call('GET', '/api/v1/instance')).statusCode).toBe(200);
	}
	const limited = await call('GET', '/api/v1/instance');
	expect(limited.statusCode).toBe(429);
	expect(limited.json().code).toBe('RL');
	expect(limited.headers['retry-after']).toBeDefined();
});

test('a percent-encoded /api path is counted like the plain one', async () => {
	prismaMock.user.count.mockResolvedValue(1);
	// The plain calls above used up this client's window; the encoded one shares it.
	expect((await call('GET', '/%61pi/v1/instance')).statusCode).toBe(429);
});
