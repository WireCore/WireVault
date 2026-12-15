import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { auth, loginAs, logout } from '../helpers/auth';

const { onResetPassword } =
	await import('../../src/services/PasswordResetService');
const { sendTemplatedMail } = await import('../../src/lib/mails');
vi.mock('../../src/lib/mails', () => ({ sendTemplatedMail: vi.fn() }));

beforeEach(() => {
	logout();
});

const ADMIN_ROUTES: [string, string][] = [
	['GET', '/api/v1/admin/users'],
	['POST', '/api/v1/admin/invites'],
	['GET', '/api/v1/admin/invites'],
	['DELETE', '/api/v1/admin/invites/inv-1'],
	['POST', '/api/v1/admin/users/u-1/password-reset'],
	['GET', '/api/v1/admin/settings/storage'],
];

test('non-admin gets 403 A-NATR on every admin route', async () => {
	for (const [method, url] of ADMIN_ROUTES) {
		logout();
		let response = await call(method as 'GET', url, { payload: {} });
		expect(response.statusCode, url).toBe(401);
		loginAs('user-1', { role: 'user' });
		response = await call(method as 'GET', url, { payload: {} });
		expect(response.statusCode, url).toBe(403);
		expect(response.json().code).toBe('A-NATR');
	}
});

test('GET users lists the accounts without secrets', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.user.findMany.mockResolvedValue([
		{
			id: 'u-1',
			keys: { userId: 'u-1' },
			twoFactorEnabled: true,
			_count: { passkeys: 0 },
		},
		{
			id: 'u-2',
			keys: null,
			twoFactorEnabled: false,
			_count: { passkeys: 0 },
		},
	]);
	const response = await call('GET', '/api/v1/admin/users');
	expect(response.json()).toEqual([
		{ id: 'u-1', hasKeys: true, twoFactor: true },
		{ id: 'u-2', hasKeys: false, twoFactor: false },
	]);
	const { select } = prismaMock.user.findMany.mock.calls[0][0];
	expect(select).toEqual({
		id: true,
		email: true,
		name: true,
		instanceRole: true,
		emailVerified: true,
		createdAt: true,
		keys: { select: { userId: true } },
		twoFactorEnabled: true,
		_count: { select: { passkeys: true } },
	});
});

test('POST invites returns a link and mailed=false without SMTP', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	const response = await call('POST', '/api/v1/admin/invites', {
		payload: { email: 'bob@example.com' },
	});
	expect(response.statusCode).toBe(201);
	expect(response.json()).toMatchObject({ id: 'inv-1', mailed: false });
	expect(response.json().link).toContain('/register?invite=');
});

test('POST invites rejects a malformed email', async () => {
	loginAs('admin-1', { role: 'admin' });
	const response = await call('POST', '/api/v1/admin/invites', {
		payload: { email: 'nope' },
	});
	expect(response.statusCode).toBe(400);
	expect(response.json().code).toBe('V-IP');
});

test('DELETE invite removes an open invite; used invites are not listed', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.instanceInvite.findMany.mockResolvedValue([]);
	await call('GET', '/api/v1/admin/invites');
	const { where, select } =
		prismaMock.instanceInvite.findMany.mock.calls[0][0];
	expect(where.usedAt).toBeNull();
	expect(select.tokenHash).toBeUndefined();

	prismaMock.instanceInvite.deleteMany.mockResolvedValueOnce({ count: 1 });
	let response = await call('DELETE', '/api/v1/admin/invites/inv-1');
	expect(response.statusCode).toBe(204);
	expect(prismaMock.instanceInvite.deleteMany).toHaveBeenCalledWith({
		where: { id: 'inv-1', usedAt: null },
	});

	prismaMock.instanceInvite.deleteMany.mockResolvedValueOnce({ count: 0 });
	response = await call('DELETE', '/api/v1/admin/invites/inv-2');
	expect(response.statusCode).toBe(404);
});

test('password-reset returns the link captured from better-auth; no SMTP means mailed=false', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.user.findUnique.mockResolvedValue({ email: 'bob@example.com' });
	auth.api.requestPasswordReset.mockImplementation(async () => {
		await onResetPassword({
			user: { email: 'bob@example.com', locale: 'de' },
			token: 'tok123',
		});
		return { status: true };
	});
	const response = await call(
		'POST',
		'/api/v1/admin/users/u-1/password-reset'
	);
	expect(response.json()).toEqual({
		link: 'https://vault.example.com/reset-password/tok123',
		mailed: false,
	});
	expect(auth.api.requestPasswordReset).toHaveBeenCalledWith({
		body: {
			email: 'bob@example.com',
			redirectTo: 'https://vault.example.com/reset-password',
		},
	});
	expect(sendTemplatedMail).not.toHaveBeenCalled();
});

test('password-reset for an unknown user is 404', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.user.findUnique.mockResolvedValue(null);
	const response = await call(
		'POST',
		'/api/v1/admin/users/nope/password-reset'
	);
	expect(response.statusCode).toBe(404);
});

test('self-service reset without SMTP sends nothing and does not reveal whether the account exists', async () => {
	// No admin context around the call: nothing is mailed, nothing throws.
	await expect(
		onResetPassword({ user: { email: 'bob@example.com' }, token: 't' })
	).resolves.toBeUndefined();
	expect(sendTemplatedMail).not.toHaveBeenCalled();
});

const MiB = 1024 * 1024;
const LIMITS = {
	sendMaxFileBytes: 25 * MiB,
	sendQuotaPerAccountBytes: 500 * MiB,
	attachmentMaxFileBytes: 25 * MiB,
	attachmentQuotaPerOwnerBytes: 1024 * MiB,
};

test('GET storage gives the defaults, stored values and the maxima', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.instanceSetting.findMany.mockResolvedValueOnce([]);
	let response = await call('GET', '/api/v1/admin/settings/storage');
	expect(response.json()).toEqual({
		limits: LIMITS,
		max: {
			sendMaxFileBytes: 100 * MiB,
			sendQuotaPerAccountBytes: 1024 * MiB,
			attachmentMaxFileBytes: 100 * MiB,
			attachmentQuotaPerOwnerBytes: 1024 * 1024 * MiB,
		},
	});

	// A stored value that is not a whole number in range counts as default.
	prismaMock.instanceSetting.findMany.mockResolvedValueOnce([
		{ key: 'send-max-file-bytes', value: String(50 * MiB) },
		{ key: 'send-quota-per-account-bytes', value: 'lots' },
		{ key: 'attachment-max-file-bytes', value: String(101 * MiB) },
		{ key: 'attachment-quota-per-owner-bytes', value: '1.5' },
	]);
	response = await call('GET', '/api/v1/admin/settings/storage');
	expect(response.json().limits).toEqual({
		...LIMITS,
		sendMaxFileBytes: 50 * MiB,
	});
});

test('PUT storage: 401 signed out, 403 A-NATR for a non-admin', async () => {
	const put = () =>
		call('PUT', '/api/v1/admin/settings/storage', { payload: LIMITS });
	expect((await put()).statusCode).toBe(401);
	loginAs('user-1', { role: 'user' });
	const response = await put();
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('A-NATR');
	expect(prismaMock.instanceSetting.upsert).not.toHaveBeenCalled();
});

test('PUT storage needs a fresh session: 403 A-RA after ten minutes', async () => {
	loginAs('admin-1', { role: 'admin', sessionAgeMs: 11 * 60 * 1000 });
	const response = await call('PUT', '/api/v1/admin/settings/storage', {
		payload: LIMITS,
	});
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('A-RA');
	expect(prismaMock.instanceSetting.upsert).not.toHaveBeenCalled();
});

test('PUT storage stores all four limits', async () => {
	loginAs('admin-1', { role: 'admin' });
	const limits = { ...LIMITS, sendMaxFileBytes: 100 * MiB };
	const response = await call('PUT', '/api/v1/admin/settings/storage', {
		payload: limits,
	});
	expect(response.statusCode).toBe(204);
	expect(prismaMock.instanceSetting.upsert).toHaveBeenCalledTimes(4);
	expect(prismaMock.instanceSetting.upsert).toHaveBeenCalledWith({
		where: { key: 'send-max-file-bytes' },
		create: { key: 'send-max-file-bytes', value: String(100 * MiB) },
		update: { value: String(100 * MiB) },
	});
});

test.each([
	['below 1 MiB', { sendMaxFileBytes: MiB - 1 }],
	['above the Send file maximum', { sendMaxFileBytes: 100 * MiB + 1 }],
	['above the Send quota maximum', { sendQuotaPerAccountBytes: 1025 * MiB }],
	[
		'above the attachment file maximum',
		{ attachmentMaxFileBytes: 101 * MiB },
	],
	['not a whole number', { attachmentQuotaPerOwnerBytes: 2 * MiB + 0.5 }],
	['not a number', { sendMaxFileBytes: 'lots' }],
	['missing', { sendMaxFileBytes: undefined }],
])('PUT storage refuses a value %s with 400 V-IP', async (_case, change) => {
	loginAs('admin-1', { role: 'admin' });
	const response = await call('PUT', '/api/v1/admin/settings/storage', {
		payload: { ...LIMITS, ...change },
	});
	expect(response.statusCode).toBe(400);
	expect(response.json().code).toBe('V-IP');
	expect(prismaMock.instanceSetting.upsert).not.toHaveBeenCalled();
});
