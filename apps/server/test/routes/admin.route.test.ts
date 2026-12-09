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
