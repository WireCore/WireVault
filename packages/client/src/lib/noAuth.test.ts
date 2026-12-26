import { expect, test, vi } from 'vitest';
import { noAuth } from '../index';

test('every call on any path refuses as /api/auth would, without a request', async () => {
	const fetch = vi.fn();
	vi.stubGlobal('fetch', fetch);
	const refused = { data: null, error: { code: 'PV-SVC', status: 403 } };
	expect(await noAuth.getSession()).toEqual(refused);
	expect(await noAuth.signOut()).toEqual(refused);
	expect(await noAuth.passkey.listUserPasskeys()).toEqual(refused);
	expect(await noAuth.organization.create({ name: 'a', slug: 'a' })).toEqual(
		refused
	);
	// Paths the type does not name (the web pages' own calls).
	const any = noAuth as unknown as Record<
		string,
		Record<string, () => Promise<unknown>>
	>;
	expect(await any.twoFactor.enable()).toEqual(refused);
	// Not a thenable: awaiting it gives it back.
	expect(await Promise.resolve(noAuth)).toBe(noAuth);
	expect(fetch).not.toHaveBeenCalled();
	vi.unstubAllGlobals();
});
