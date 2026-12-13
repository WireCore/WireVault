import { expect, test, vi } from 'vitest';

test("the web pages' cookie client is replaced: every call refuses as /api/auth would, without a request", async () => {
	const fetch = vi.fn();
	vi.stubGlobal('fetch', fetch);
	// What the web pages import (`../lib/authClient`): better-auth's client
	// throws on the WebView's tauri:// origin.
	const { authClient } = await import('@web/lib/authClient');
	const refused = { data: null, error: { code: 'PV-SVC', status: 403 } };
	expect(await authClient.getSession()).toEqual(refused);
	expect(
		await authClient.organization.leave({ organizationId: 'o1' })
	).toEqual(refused);
	expect(await authClient.twoFactor.enable({ password: 'x' })).toEqual(
		refused
	);
	expect(await authClient.passkey.addPasskey()).toEqual(refused);
	expect(fetch).not.toHaveBeenCalled();
	vi.unstubAllGlobals();
});
