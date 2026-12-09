import { expect, test, vi } from 'vitest';

const dir = await vi.hoisted(async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hibp-'));
	fs.writeFileSync(path.join(d, '5BAA6.txt'), 'ABC:1\r\nDEF:0\r\n');
	process.env.HIBP_MODE = 'offline';
	process.env.HIBP_DATA_DIR = d;
	return d;
});

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { call } from '../helpers/app';

test('offline: reads <HIBP_DATA_DIR>/<PREFIX>.txt', async () => {
	expect(dir).toBeTruthy();
	const r = await call('GET', '/api/v1/breach/range/5baa6');
	expect(r.statusCode).toBe(200);
	expect(r.headers['content-type']).toMatch(/^text\/plain/);
	expect(r.body).toBe('ABC:1\r\nDEF:0\r\n');
	expect(fetchMock).not.toHaveBeenCalled();
});

test('offline: missing file answers 404 B-NF', async () => {
	const r = await call('GET', '/api/v1/breach/range/00000');
	expect(r.statusCode).toBe(404);
	expect(r.json().code).toBe('B-NF');
});
