import { beforeEach, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { auth, loginAs, logout } from '../helpers/auth';
import {
	requireAdmin,
	requireFreshUser,
	requireUser,
} from '../../src/services/AuthService';

// A new request each time: the session is looked up once per request.
const request = () => ({ headers: {} }) as never;

beforeEach(() => {
	logout();
	prismaMock.$queryRaw.mockResolvedValue([{ key: 'registration-lock' }]);
	// No account yet: the lock-free pre-check lets the sign-up through.
	prismaMock.user.count.mockResolvedValue(0);
});

test('requireUser: no session is A-NA, a session gives the user id', async () => {
	await expect(requireUser(request())).rejects.toMatchObject({
		status: 401,
		code: 'A-NA',
	});
	loginAs('u1');
	expect(await requireUser(request())).toBe('u1');
});

test('requireFreshUser: 10 minutes pass, 11 do not (A-RA)', async () => {
	loginAs('u1', { sessionAgeMs: 9 * 60_000 });
	expect(await requireFreshUser(request())).toBe('u1');
	loginAs('u1', { sessionAgeMs: 11 * 60_000 });
	await expect(requireFreshUser(request())).rejects.toMatchObject({
		status: 403,
		code: 'A-RA',
	});
});

test('requireAdmin: only instanceRole admin (A-NATR)', async () => {
	loginAs('u1', { role: 'user' });
	await expect(requireAdmin(request())).rejects.toMatchObject({
		status: 403,
		code: 'A-NATR',
	});
	loginAs('a1', { role: 'admin' });
	expect(await requireAdmin(request())).toBe('a1');
});

test('/api/auth/* passes through to better-auth', async () => {
	loginAs();
	const response = await call('GET', '/api/auth/get-session');
	expect(response.statusCode).toBe(200);
	expect(auth.handler).toHaveBeenCalledTimes(1);
	expect(prismaMock.$transaction).not.toHaveBeenCalled();
});

test('sign-up runs in the registration transaction, under the lock', async () => {
	loginAs();
	const response = await call('POST', '/api/auth/sign-up/email', {
		payload: { email: 'a@x', password: 'password1', inviteToken: 'tok' },
	});
	expect(response.statusCode).toBe(200);
	expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
	expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
});

test('a refused sign-up keeps its status and body', async () => {
	loginAs();
	auth.handler.mockResolvedValue(
		Response.json({ code: 'I-RQ' }, { status: 403 })
	);
	const response = await call('POST', '/api/auth/sign-up/email', {
		payload: { email: 'a@x', password: 'password1' },
	});
	expect(response.statusCode).toBe(403);
	expect(response.json()).toEqual({ code: 'I-RQ' });
});

test('the pre-check refuses an uninvited sign-up without a transaction', async () => {
	loginAs();
	prismaMock.user.count.mockResolvedValue(1);
	const response = await call('POST', '/api/auth/sign-up/email', {
		payload: { email: 'a@x', password: 'password1' },
	});
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('I-RQ');
	expect(prismaMock.$transaction).not.toHaveBeenCalled();
	expect(auth.handler).not.toHaveBeenCalled();
});

test('the pre-check refuses unknown, used and expired invites with I-IV', async () => {
	loginAs();
	prismaMock.user.count.mockResolvedValue(1);
	const payload = { email: 'a@x', password: 'password1', inviteToken: 't' };
	const past = new Date(Date.now() - 1000);
	for (const found of [
		null,
		{ usedAt: new Date(), expiresAt: new Date(Date.now() + 1e6) },
		{ usedAt: null, expiresAt: past },
	]) {
		prismaMock.instanceInvite.findUnique.mockResolvedValue(found);
		const response = await call('POST', '/api/auth/sign-up/email', {
			payload,
		});
		expect([response.statusCode, response.json().code]).toEqual([
			403,
			'I-IV',
		]);
	}
	expect(prismaMock.$transaction).not.toHaveBeenCalled();
});

test('a plausible invite passes the pre-check into the transaction', async () => {
	loginAs();
	prismaMock.user.count.mockResolvedValue(1);
	prismaMock.instanceInvite.findUnique.mockResolvedValue({
		usedAt: null,
		expiresAt: new Date(Date.now() + 1e6),
	});
	const response = await call('POST', '/api/auth/sign-up/email', {
		payload: { email: 'a@x', password: 'password1', inviteToken: 't' },
	});
	expect(response.statusCode).toBe(200);
	expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
});

test('no lock in time gives 503 R-BUSY, not 500', async () => {
	loginAs();
	prismaMock.$queryRaw.mockRejectedValue(
		new Error('Lock wait timeout exceeded; try restarting transaction')
	);
	const response = await call('POST', '/api/auth/sign-up/email', {
		payload: { email: 'a@x', password: 'password1' },
	});
	expect(response.statusCode).toBe(503);
	expect(response.json().code).toBe('R-BUSY');
});
