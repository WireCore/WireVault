import { beforeEach, expect, test, vi } from 'vitest';

vi.hoisted(() => {
	process.env.TWOFACTOR_DIRECTORY = 'off';
});

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import { call } from '../helpers/app';
import { loginAs } from '../helpers/auth';
import { refreshDirectory } from '../../src/services/TwoFactorDirectoryService';

beforeEach(() => loginAs());

test('off: never connects and serves an empty list', async () => {
	await refreshDirectory();
	expect(fetchMock).not.toHaveBeenCalled();
	const r = await call('GET', '/api/v1/twofactor-directory');
	expect(r.json()).toEqual({ domains: [] });
});
