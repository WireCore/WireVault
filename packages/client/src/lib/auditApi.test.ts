import { afterEach, expect, test, vi } from 'vitest';
import { reportExport } from './auditApi';

afterEach(() => vi.unstubAllGlobals());

test('the export report posts without a body', async () => {
	const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
	vi.stubGlobal('fetch', fetcher);
	await reportExport();
	expect(fetcher).toHaveBeenCalledTimes(1);
	const [url, init] = fetcher.mock.calls[0] as unknown as [
		string,
		RequestInit,
	];
	expect(url).toBe('/api/v1/audit/export');
	expect(init.method).toBe('POST');
	expect(init.body).toBeUndefined();
});

test('a failing report does not throw', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response('{}', { status: 500 }))
	);
	await expect(reportExport()).resolves.toBeUndefined();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new Error('offline');
		})
	);
	await expect(reportExport()).resolves.toBeUndefined();
});
