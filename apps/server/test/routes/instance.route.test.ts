import { beforeEach, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs, logout } from '../helpers/auth';

beforeEach(() => {
	logout();
});

test('GET /api/v1/instance reports setup, invite and the mail flag', async () => {
	prismaMock.user.count.mockResolvedValueOnce(0);
	let response = await call('GET', '/api/v1/instance');
	expect(response.statusCode).toBe(200);
	expect(response.json()).toEqual({ registration: 'setup', mail: false });

	prismaMock.user.count.mockResolvedValueOnce(3);
	response = await call('GET', '/api/v1/instance');
	expect(response.json()).toEqual({ registration: 'invite', mail: false });
});

test('POST /api/v1/instance/invites needs sign-in and the admin role', async () => {
	let response = await call('POST', '/api/v1/instance/invites', {
		payload: {},
	});
	expect(response.statusCode).toBe(401);
	expect(response.json().code).toBe('A-NA');

	loginAs('user-1', { role: 'user' });
	response = await call('POST', '/api/v1/instance/invites', { payload: {} });
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('A-NATR');
});

test('the admin gets the invite link back', async () => {
	loginAs('admin-1', { role: 'admin' });
	prismaMock.instanceInvite.create.mockResolvedValue({ id: 'inv-1' });
	const response = await call('POST', '/api/v1/instance/invites', {
		payload: { email: 'bob@example.com' },
	});
	expect(response.statusCode).toBe(201);
	expect(response.json()).toMatchObject({ id: 'inv-1', mailed: false });
	expect(response.json().link).toContain('/register?invite=');
});

test('a malformed email is V-IP', async () => {
	loginAs('admin-1', { role: 'admin' });
	const response = await call('POST', '/api/v1/instance/invites', {
		payload: { email: 'nope' },
	});
	expect(response.statusCode).toBe(400);
	expect(response.json().code).toBe('V-IP');
});
