import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import { cookies } from '../helpers/authFlow';
import {
	type Who,
	account,
	api,
	auth,
	resetDatabase,
	sessionReads,
} from '../helpers/org';

/// Own sessions: list without tokens, revoke one, revoke all others.

let alice: Who;
let counter = 0;

// `account` leaves the session of the sign-up next to the proven sign-in.
async function user(name: string) {
	const who = await account(name);
	await prisma.session.deleteMany({
		where: { userId: who.id, keyProof: null },
	});
	return who;
}

beforeEach(async () => {
	await resetDatabase();
	alice = await user('alice');
});

/// A second sign-in of the same account, with a possession proof.
async function secondSession(who: Who, name = 'alice'): Promise<Who> {
	const response = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: `10.15.0.${++counter}`,
		payload: { email: `${name}@example.com`, password: 'correct horse' },
		headers: { 'user-agent': 'Second/1.0' },
	});
	expect(response.statusCode).toBe(200);
	const row = await prisma.session.findFirstOrThrow({
		where: { userId: who.id },
		orderBy: { createdAt: 'desc' },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: row.id, verifiedAt: new Date() },
	});
	return { ...who, cookie: cookies(response) };
}

type Listed = {
	id: string;
	createdAt: string;
	lastActiveAt: string;
	ipAddress: string | null;
	userAgent: string | null;
	current: boolean;
};

const list = async (who: Who) => {
	const response = await api('GET', '/api/v1/sessions', who);
	expect(response.statusCode).toBe(200);
	return response.json<Listed[]>();
};

test('lists own sessions without tokens and marks the current one', async () => {
	const second = await secondSession(alice);
	const bob = await user('bob');

	const sessions = await list(second);
	expect(sessions).toHaveLength(2);
	expect(sessions.filter((s) => s.current)).toHaveLength(1);
	expect(sessions[0].current).toBe(true);
	expect(sessions[0].userAgent).toBe('Second/1.0');
	expect(Object.keys(sessions[0]).sort()).toEqual([
		'createdAt',
		'current',
		'id',
		'ipAddress',
		'lastActiveAt',
		'userAgent',
	]);
	const raw = await api('GET', '/api/v1/sessions', second);
	for (const row of await prisma.session.findMany()) {
		expect(raw.body).not.toContain(row.token);
	}
	expect(await list(bob)).toHaveLength(1);
});

test('revokes another own session, the revoked cookie gets 401', async () => {
	const second = await secondSession(alice);
	const other = (await list(second)).find((s) => !s.current)!;

	const revoked = await api('DELETE', `/api/v1/sessions/${other.id}`, second);
	expect(revoked.statusCode).toBe(204);
	expect((await api('GET', '/api/v1/sessions', alice)).statusCode).toBe(401);
	expect(await list(second)).toHaveLength(1);
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'session.revoke', actorUserId: alice.id },
		})
	).toMatchObject([
		{
			orgId: null,
			targetType: 'session',
			targetId: other.id,
			data: { count: 1 },
		},
	]);
});

test('cannot revoke a foreign session (S-NF) or the current one (S-CUR)', async () => {
	const bob = await user('bob');
	const [bobs] = await list(bob);

	const foreign = await api('DELETE', `/api/v1/sessions/${bobs.id}`, alice);
	expect(foreign.statusCode).toBe(404);
	expect(foreign.json().code).toBe('S-NF');
	const unknown = await api('DELETE', '/api/v1/sessions/nope', alice);
	expect(unknown.json().code).toBe('S-NF');

	const [mine] = await list(alice);
	const own = await api('DELETE', `/api/v1/sessions/${mine.id}`, alice);
	expect(own.statusCode).toBe(400);
	expect(own.json().code).toBe('S-CUR');
	expect(await list(bob)).toHaveLength(1);
});

test('revoke all others keeps the current session', async () => {
	await secondSession(alice);
	const third = await secondSession(alice);
	const bob = await user('bob');

	const response = await api('DELETE', '/api/v1/sessions', third);
	expect(response.statusCode).toBe(204);
	const left = await list(third);
	expect(left).toHaveLength(1);
	expect(left[0].current).toBe(true);
	expect(await list(bob)).toHaveLength(1);
	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.revoke' },
	});
	expect(event).toMatchObject({
		orgId: null,
		actorUserId: alice.id,
		targetType: 'user',
		targetId: alice.id,
		data: { count: 2 },
	});
});

test('revoke all others counts only the sessions it ended, not expired ones', async () => {
	await secondSession(alice);
	await prisma.session.updateMany({
		where: { userId: alice.id, userAgent: 'Second/1.0' },
		data: { expiresAt: new Date(Date.now() - 60_000) },
	});
	await secondSession(alice);

	expect((await api('DELETE', '/api/v1/sessions', alice)).statusCode).toBe(
		204
	);
	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.revoke' },
	});
	expect(event.data).toEqual({ count: 1 });
});

test('service session gets 403 PV-SVC', async () => {
	const owner = alice;
	const { randomUUID } = await import('node:crypto');
	const org = await api('POST', '/api/auth/organization/create', owner, {
		name: 'Acme',
		slug: `acme-${randomUUID()}`,
	});
	const orgId = org.json<{ id: string }>().id;
	const created = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		owner
	);
	const { setupToken } = created.json<{ setupToken: string }>();
	const setup = await call('POST', '/api/v1/service/setup', {
		remoteAddress: '10.77.9.1',
		payload: {
			token: setupToken,
			publicKey: Buffer.alloc(32, 5).toString('base64'),
		},
	});
	const { apiToken } = setup.json<{ apiToken: string }>();
	const opened = await call('POST', '/api/v1/service/session', {
		remoteAddress: '10.79.9.1',
		payload: { token: apiToken },
	});
	const { sessionToken } = opened.json<{ sessionToken: string }>();
	const headers = { authorization: `Bearer ${sessionToken}` };
	for (const [method, url] of [
		['GET', '/api/v1/sessions'],
		['DELETE', '/api/v1/sessions'],
		['DELETE', '/api/v1/sessions/x'],
	] as const) {
		const refused = await call(method, url, { headers });
		expect(refused.statusCode).toBe(403);
		expect(refused.json().code).toBe('PV-SVC');
	}
});

test("better-auth's own session routes are refused (403 A-OFF); signing out still works", async () => {
	const second = await secondSession(alice);
	const row = await prisma.session.findFirstOrThrow({
		where: { userId: alice.id },
		orderBy: { createdAt: 'desc' },
	});
	const listed = await api('GET', '/api/auth/list-sessions', alice);
	expect([listed.statusCode, listed.json().code]).toEqual([403, 'A-OFF']);
	expect(listed.body).not.toContain(row.token);
	for (const [path, body] of [
		['revoke-session', { token: row.token }],
		['revoke-sessions', {}],
		['revoke-other-sessions', {}],
	] as const) {
		const refused = await auth(path, alice, body);
		expect([refused.statusCode, refused.json().code]).toEqual([
			403,
			'A-OFF',
		]);
	}
	expect(await prisma.session.count({ where: { userId: alice.id } })).toBe(2);

	expect((await auth('sign-out', second, {})).statusCode).toBe(200);
	expect(await prisma.session.count({ where: { userId: alice.id } })).toBe(1);
});

test('a request reads its session once, also on /api/auth', async () => {
	expect(await sessionReads(() => list(alice))).toBe(1);
	expect(
		await sessionReads(async () => {
			const response = await api('DELETE', '/api/v1/sessions', alice);
			expect(response.statusCode).toBe(204);
		})
	).toBe(1);
	const get = (path: string) => async () => {
		const response = await call('GET', `/api/auth/${path}`, {
			headers: { cookie: alice.cookie },
		});
		expect(response.statusCode).toBe(200);
	};
	// The hook's check shares the read with the endpoint.
	expect(await sessionReads(get('get-session'))).toBe(1);
	expect(await sessionReads(get('organization/list'))).toBe(1);
	expect(await sessionReads(get('passkey/list-user-passkeys'))).toBe(1);
	// Endpoints that read the session anew take the hook's read: a sensitive
	// one and the sign-out.
	const post = (path: string, payload: object) => async () => {
		const response = await call('POST', `/api/auth/${path}`, {
			payload,
			headers: { cookie: alice.cookie },
		});
		expect(response.statusCode).toBe(200);
	};
	expect(
		await sessionReads(
			post('two-factor/enable', { password: 'correct horse' })
		)
	).toBe(1);
	expect(await sessionReads(post('sign-out', {}))).toBe(1);
});
