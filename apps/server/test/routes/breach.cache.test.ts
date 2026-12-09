import { beforeEach, expect, test, vi } from 'vitest';

// Every body below is 39 bytes, so a 100-byte cap holds two entries.
vi.hoisted(() => {
	process.env.HIBP_CACHE_MAX_BYTES = '100';
});

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { range } from '../../src/services/BreachService';

beforeEach(() => {
	fetchMock.mockReset();
	fetchMock.mockImplementation(async () => {
		return new Response('00D4F6E8FA6EECAD2A3AA415EEC418D38EC:2\r\n');
	});
});

test('cache evicts oldest entries once the byte cap is exceeded', async () => {
	await range('00001');
	await range('00002');
	await range('00003'); // 117 bytes > 100: 00001 goes
	expect(fetchMock).toHaveBeenCalledTimes(3);
	await range('00002');
	await range('00003');
	expect(fetchMock).toHaveBeenCalledTimes(3); // still cached
	await range('00001');
	expect(fetchMock).toHaveBeenCalledTimes(4); // was evicted
});
