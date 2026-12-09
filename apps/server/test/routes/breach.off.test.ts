import { expect, test, vi } from 'vitest';

vi.hoisted(() => {
	process.env.HIBP_MODE = 'off';
});

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { call } from '../helpers/app';

test('off: answers 503 B-OFF', async () => {
	const r = await call('GET', '/api/v1/breach/range/5BAA6');
	expect(r.statusCode).toBe(503);
	expect(r.json().code).toBe('B-OFF');
	expect(fetchMock).not.toHaveBeenCalled();
});
