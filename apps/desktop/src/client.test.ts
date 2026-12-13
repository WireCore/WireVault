import { expect, test, vi } from 'vitest';

const createClient = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client', () => ({ createClient }));

import { startClient } from './client';

test("the page's idle timer is off in the app: Rust decides (one timer)", () => {
	startClient({ createCryptoBackend: vi.fn() });
	expect(createClient).toHaveBeenCalledWith(
		expect.objectContaining({ autoLock: false })
	);
});
