import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';

vi.mock('../../src/lib/mails', () => ({ sendTemplatedMail: vi.fn() }));
const { sendTemplatedMail } = await import('../../src/lib/mails');

/// `require-2fa` on or off; the account has TOTP and/or `passkeys` passkeys.
function setup(options: {
	required: boolean;
	totp?: boolean;
	passkeys?: number;
}) {
	prismaMock.instanceSetting.findUnique.mockResolvedValue(
		options.required ? { key: 'require-2fa', value: 'true' } : null
	);
	prismaMock.user.findUnique.mockResolvedValue({
		twoFactorEnabled: options.totp ?? false,
	});
	prismaMock.passkey.count.mockResolvedValue(options.passkeys ?? 0);
}

beforeEach(() => {
	logout();
});

test('with require-2fa on, an account without 2fa gets 403 A-2FA on vaults, keys, admin and sync routes', async () => {
	loginAs('admin-1', { role: 'admin' });
	setup({ required: true });
	for (const [method, url] of [
		['GET', '/api/v1/sync'],
		['GET', '/api/v1/keys/me'],
		['DELETE', '/api/v1/vaults/00000000-0000-7000-8000-000000000000'],
		['GET', '/api/v1/admin/users'],
	] as const) {
		const response = await call(method, url, { payload: {} });
		expect(response.statusCode, url).toBe(403);
		expect(response.json().code, url).toBe('A-2FA');
	}
});

test('exempt routes stay reachable: GET /instance (and the better-auth routes behind /api/auth)', async () => {
	loginAs('user-1');
	setup({ required: true });
	prismaMock.user.count.mockResolvedValue(3);
	prismaMock.instanceSetting.findMany.mockResolvedValue([]);
	const instance = await call('GET', '/api/v1/instance');
	expect(instance.statusCode).toBe(200);
	expect(instance.json()).toMatchObject({ require2fa: true });
	// Not behind the check: it is handed to better-auth (mocked here).
	const auth = await call('GET', '/api/auth/get-session');
	expect(auth.statusCode).toBe(200);
});

test('an account with totp or a passkey passes; with require-2fa off nobody is asked', async () => {
	loginAs('user-1');
	prismaMock.userKeys.findUnique.mockResolvedValue(null);
	for (const options of [
		{ required: true, totp: true },
		{ required: true, passkeys: 1 },
		{ required: false },
	]) {
		setup(options);
		const response = await call('GET', '/api/v1/keys/me');
		expect(response.json().code, JSON.stringify(options)).not.toBe('A-2FA');
	}
});

test('admin without own 2fa cannot enable require-2fa (409 A-2FS); with 2fa and fresh session he can', async () => {
	loginAs('admin-1', { role: 'admin' });
	setup({ required: false });
	let response = await call('PUT', '/api/v1/admin/settings/require-2fa', {
		payload: { enabled: true },
	});
	expect(response.statusCode).toBe(409);
	expect(response.json().code).toBe('A-2FS');
	expect(prismaMock.instanceSetting.upsert).not.toHaveBeenCalled();

	setup({ required: false, totp: true });
	loginAs('admin-1', { role: 'admin', sessionAgeMs: 11 * 60_000 });
	response = await call('PUT', '/api/v1/admin/settings/require-2fa', {
		payload: { enabled: true },
	});
	expect(response.json().code).toBe('A-RA');

	loginAs('admin-1', { role: 'admin' });
	response = await call('PUT', '/api/v1/admin/settings/require-2fa', {
		payload: { enabled: true },
	});
	expect(response.statusCode).toBe(204);
	expect(prismaMock.instanceSetting.upsert).toHaveBeenCalledWith(
		expect.objectContaining({
			where: { key: 'require-2fa' },
			create: { key: 'require-2fa', value: 'true' },
		})
	);
});

test('an admin can always switch require-2fa off', async () => {
	loginAs('admin-1', { role: 'admin' });
	setup({ required: false });
	const response = await call('PUT', '/api/v1/admin/settings/require-2fa', {
		payload: { enabled: false },
	});
	expect(response.statusCode).toBe(204);
});

test('GET users lists whether an account has 2fa', async () => {
	loginAs('admin-1', { role: 'admin' });
	setup({ required: false });
	prismaMock.user.findMany.mockResolvedValue([
		{
			id: 'u-1',
			keys: null,
			twoFactorEnabled: true,
			_count: { passkeys: 0 },
		},
		{
			id: 'u-2',
			keys: null,
			twoFactorEnabled: false,
			_count: { passkeys: 2 },
		},
		{
			id: 'u-3',
			keys: null,
			twoFactorEnabled: false,
			_count: { passkeys: 0 },
		},
	]);
	const response = await call('GET', '/api/v1/admin/users');
	expect(
		response.json<{ twoFactor: boolean }[]>().map((u) => u.twoFactor)
	).toEqual([true, true, false]);
	expect(JSON.stringify(response.json())).not.toContain('passkeys');
});

test('reset-2fa clears totp, backup codes and passkeys, ends sessions and mails the user when SMTP is set', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.user.findUnique.mockResolvedValue({
		id: 'u-1',
		email: 'bob@example.com',
		locale: 'de',
	});
	const response = await call('POST', '/api/v1/admin/users/u-1/reset-2fa');
	expect(response.statusCode).toBe(204);
	expect(prismaMock.twoFactor.deleteMany).toHaveBeenCalledWith({
		where: { userId: 'u-1' },
	});
	expect(prismaMock.passkey.deleteMany).toHaveBeenCalledWith({
		where: { userId: 'u-1' },
	});
	expect(prismaMock.session.deleteMany).toHaveBeenCalledWith({
		where: { userId: 'u-1' },
	});
	expect(prismaMock.user.update).toHaveBeenCalledWith({
		where: { id: 'u-1' },
		data: { twoFactorEnabled: false },
	});
	// SMTP is not configured in this file.
	expect(sendTemplatedMail).not.toHaveBeenCalled();
});

test('reset-2fa on oneself → 400 V-IP; unknown user → 404', async () => {
	loginAs('admin-1', { role: 'admin' });
	let response = await call('POST', '/api/v1/admin/users/admin-1/reset-2fa');
	expect(response.statusCode).toBe(400);
	expect(response.json().code).toBe('V-IP');
	expect(prismaMock.passkey.deleteMany).not.toHaveBeenCalled();

	prismaMock.user.findUnique.mockResolvedValue(null);
	response = await call('POST', '/api/v1/admin/users/nope/reset-2fa');
	expect(response.statusCode).toBe(404);
});

test('reset-2fa needs a fresh session', async () => {
	loginAs('admin-1', { role: 'admin', sessionAgeMs: 11 * 60_000 });
	const response = await call('POST', '/api/v1/admin/users/u-1/reset-2fa');
	expect(response.json().code).toBe('A-RA');
});
