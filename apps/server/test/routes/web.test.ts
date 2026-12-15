import { expect, test, vi } from 'vitest';

await vi.hoisted(async () => {
	const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const root = mkdtempSync(join(tmpdir(), 'wirevault-web-'));
	mkdirSync(join(root, 'assets'));
	writeFileSync(join(root, 'index.html'), '<div id="app"></div>');
	writeFileSync(join(root, 'send.html'), '<div id="send"></div>');
	writeFileSync(
		join(root, 'assets', 'x.wasm'),
		new Uint8Array([0, 97, 115, 109])
	);
	process.env.WEB_ROOT = root;
	process.env.HIBP_MODE = 'off';
});

import { call } from '../helpers/app';

test('serves index.html at /', async () => {
	const r = await call('GET', '/');
	expect(r.statusCode).toBe(200);
	expect(r.body).toContain('<div id="app">');
});

test('serves wasm with application/wasm', async () => {
	const r = await call('GET', '/assets/x.wasm');
	expect(r.headers['content-type']).toBe('application/wasm');
});

test('unknown non-api GET falls back to index.html', async () => {
	const r = await call('GET', '/vault/123');
	expect(r.statusCode).toBe(200);
	expect(r.body).toContain('<div id="app">');
});

test('unknown /api route stays a JSON 404', async () => {
	const r = await call('GET', '/api/v1/nope');
	expect(r.statusCode).toBe(404);
	expect(r.headers['content-type']).toMatch(/json/);
	expect(r.json().code).toBe('NF');
});

test('WireCloud paths stay a JSON 404 in local mode', async () => {
	for (const url of ['/.well-known/wirecloud-tool.json', '/wc/v1/events']) {
		const r = await call('GET', url);
		expect(r.statusCode).toBe(404);
		expect(r.json().code).toBe('NF');
	}
});

test('other /.well-known/ paths fall back to index.html', async () => {
	const r = await call('GET', '/.well-known/change-password');
	expect(r.statusCode).toBe(200);
	expect(r.body).toContain('<div id="app">');
	const tool = await call('GET', '/.well-known/wirecloud-tool.json?x=1');
	expect([tool.statusCode, tool.json().code]).toEqual([404, 'NF']);
});

test('a POST to an unknown route is a JSON 404', async () => {
	const r = await call('POST', '/vault/123');
	expect(r.statusCode).toBe(404);
	expect(r.json().code).toBe('NF');
});

test('CSP allows wasm and same-origin workers only', async () => {
	const csp = (await call('GET', '/')).headers[
		'content-security-policy'
	] as string;
	expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
	expect(csp).toContain("worker-src 'self'");
	// Image previews of attachments are object URLs.
	expect(csp).toContain("img-src 'self' data: blob:");
	expect(csp).not.toContain('unsafe-inline');
});

test('Send and request links get the small send page, with CSP and no referrer', async () => {
	for (const url of [
		'/s/1b4e28ba-2fa1-4d2b-883f-0016d3cca427',
		'/r/1b4e28ba-2fa1-4d2b-883f-0016d3cca427?x=1',
	]) {
		const r = await call('GET', url);
		expect(r.statusCode).toBe(200);
		expect(r.body).toContain('<div id="send">');
		expect(r.headers['referrer-policy']).toBe('no-referrer');
		expect(r.headers['content-security-policy']).toContain(
			"connect-src 'self'"
		);
	}
	// Anything else under the letters stays the app.
	for (const url of ['/s', '/s/a/b', '/sends'])
		expect((await call('GET', url)).body).toContain('<div id="app">');
});
