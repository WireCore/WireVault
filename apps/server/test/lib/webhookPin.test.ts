import { setGlobalProxyFromEnv } from 'node:http';
import { createServer, request, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
	vi,
} from 'vitest';
import { selfSigned } from '../helpers/tlsTarget';

// The resolver is ours: `pin.invalid` and `rebind.invalid` exist only here.
const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup }));

import {
	checkTarget,
	LOOKUP_TIMEOUT_MS,
	post,
	TargetError,
	webhookAgent,
} from '../../src/lib/webhookTarget';

/// Review Focus 5, the pin: the request connects to the address that was
/// checked, whatever a second lookup would answer; the certificate is still
/// checked for the host name; an env proxy cannot take the request past it.

let checked: Server; // 127.0.0.1:port
let other: Server; // 127.0.0.2:port, the rebinding target
let port = 0;
let hits: string[] = [];
const notFound = () =>
	Promise.reject(
		Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' })
	);

const listen = (server: Server, host: string, p: number) =>
	new Promise<void>((r) => server.listen(p, host, r));

beforeAll(async () => {
	const { key, cert } = selfSigned(['DNS:pin.invalid', 'DNS:rebind.invalid']);
	webhookAgent.options.ca = cert;
	const make = (name: string) =>
		createServer({ key, cert }, (req, res) => {
			hits.push(name);
			req.resume();
			res.writeHead(200).end();
		});
	checked = make('checked');
	other = make('other');
	await listen(checked, '127.0.0.1', 0);
	port = (checked.address() as AddressInfo).port;
	await listen(other, '127.0.0.2', port);
});

afterAll(async () => {
	for (const s of [checked, other]) {
		s.closeAllConnections();
		await new Promise((r) => s.close(r));
	}
});

beforeEach(() => {
	hits = [];
	dns.lookup.mockImplementation(notFound);
});
afterEach(() => vi.unstubAllEnvs());

const send = (url: string, address = '127.0.0.1') =>
	post({ url: new URL(url), address, family: 4 }, {}, '{}');

test('the request goes to the pinned address; the host name itself never resolves', async () => {
	expect(await send(`https://pin.invalid:${port}/hook`)).toBe(200);
	expect(hits).toEqual(['checked']);
	expect(dns.lookup).not.toHaveBeenCalled();
});

test('the certificate is still checked for the host name', async () => {
	const error = await send(`https://unnamed.invalid:${port}/hook`).catch(
		(e: unknown) => e
	);
	expect((error as { code?: string }).code).toBe(
		'ERR_TLS_CERT_ALTNAME_INVALID'
	);
	expect(hits).toEqual([]);
});

test('a second resolution to another (private) address changes nothing: the request goes to the checked one', async () => {
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	dns.lookup
		.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
		.mockResolvedValue([{ address: '127.0.0.2', family: 4 }]);
	const target = await checkTarget(`https://rebind.invalid:${port}/hook`);
	expect(await post(target, {}, '{}')).toBe(200);
	expect(hits).toEqual(['checked']);
	expect(dns.lookup).toHaveBeenCalledTimes(1);
});

test('an answer with a public and a private address is refused', async () => {
	dns.lookup.mockResolvedValue([
		{ address: '8.8.8.8', family: 4 },
		{ address: '10.0.0.1', family: 4 },
	]);
	const error = await checkTarget('https://rebind.invalid/hook').catch(
		(e: unknown) => e
	);
	expect(error).toEqual(new TargetError('private'));
});

test('an env proxy on the global agent does not carry webhook requests', async () => {
	const restore = setGlobalProxyFromEnv({
		HTTPS_PROXY: 'http://127.0.0.1:1',
	});
	try {
		// Control: a request on the global agent now goes to the dead proxy.
		const control = await new Promise<unknown>((resolve) =>
			request(`https://127.0.0.1:${port}/`, () => resolve('answered'))
				.on('error', (e) => resolve((e as { code?: string }).code))
				.end()
		);
		expect(control).toBe('ECONNREFUSED');
		expect(await send(`https://pin.invalid:${port}/hook`)).toBe(200);
		expect(hits).toEqual(['checked']);
	} finally {
		restore();
	}
});

test('a lookup that never answers is given up after 5 seconds', async () => {
	vi.useFakeTimers();
	let end = () => {};
	dns.lookup.mockImplementation(
		() =>
			new Promise((r) => {
				end = () => r([{ address: '8.8.8.8', family: 4 }]);
			})
	);
	try {
		const result = checkTarget('https://hang.invalid/hook').catch(
			(e: unknown) => e
		);
		await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS);
		expect(await result).toEqual(new TargetError('dns'));
	} finally {
		end(); // frees the lookup slot
		vi.useRealTimers();
	}
});
