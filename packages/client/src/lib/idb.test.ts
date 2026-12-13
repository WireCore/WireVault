// @vitest-environment node
// jsdom's DOMException is no `Error`; Node's and a browser's are.
import { afterEach, expect, test, vi } from 'vitest';
import { idbItem } from './idb';

afterEach(() => vi.unstubAllGlobals());

test('a database without its object store rejects instead of hanging', async () => {
	const close = vi.fn();
	vi.stubGlobal('indexedDB', {
		open: () => {
			// Version 1 made elsewhere without the store: no upgrade.
			const request = {
				result: {
					transaction: () => {
						throw new DOMException('no store', 'NotFoundError');
					},
					close,
				},
				onsuccess: () => {},
			};
			setTimeout(() => request.onsuccess());
			return request;
		},
	});
	await expect(idbItem('connection').getValue()).rejects.toThrow('no store');
	expect(close).toHaveBeenCalled();
});
