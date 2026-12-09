import { beforeEach, expect, test, vi } from 'vitest';

const S1 = '0018A45C4D1DEF81644B54AB7F969B88D65';
const S2 = '00D4F6E8FA6EECAD2A3AA415EEC418D38EC';

const dir = await vi.hoisted(async () => {
	const fs = await import('node:fs');
	const os = await import('node:os');
	const path = await import('node:path');
	const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hibp-'));
	fs.writeFileSync(
		path.join(d, '5BAA6.txt'),
		'0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n00D4F6E8FA6EECAD2A3AA415EEC418D38EC:0\r\n'
	);
	fs.writeFileSync(path.join(d, 'EEEEE.txt'), '');
	fs.writeFileSync(path.join(d, 'FFFFF.txt'), '<html>oops</html>\n');
	process.env.HIBP_MODE = 'offline';
	process.env.HIBP_DATA_DIR = d;
	return d;
});

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { call } from '../helpers/app';
import { loginAs } from '../helpers/auth';

beforeEach(() => loginAs());

test('offline: reads <HIBP_DATA_DIR>/<PREFIX>.txt', async () => {
	expect(dir).toBeTruthy();
	const r = await call('GET', '/api/v1/breach/range/5baa6');
	expect(r.statusCode).toBe(200);
	expect(r.headers['content-type']).toMatch(/^text\/plain/);
	expect(r.body).toBe(`${S1}:1\r\n${S2}:0\r\n`);
	expect(fetchMock).not.toHaveBeenCalled();
});

test('offline: missing file answers 404 B-NF', async () => {
	const r = await call('GET', '/api/v1/breach/range/00000');
	expect(r.statusCode).toBe(404);
	expect(r.json().code).toBe('B-NF');
});

test('offline: an empty file answers 502 B-UP', async () => {
	const r = await call('GET', '/api/v1/breach/range/EEEEE');
	expect(r.statusCode).toBe(502);
	expect(r.json().code).toBe('B-UP');
});

test('offline: a malformed file answers 502 B-UP', async () => {
	const r = await call('GET', '/api/v1/breach/range/FFFFF');
	expect(r.statusCode).toBe(502);
	expect(r.json().code).toBe('B-UP');
});
