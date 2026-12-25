import { beforeEach, expect, test, vi } from 'vitest';

// Lets a test make the audit write (inside the connect transaction) fail.
const audit = vi.hoisted(() => ({ fail: false }));
vi.mock('services/AuditService', async (importOriginal) => {
	const original =
		await importOriginal<typeof import('services/AuditService')>();
	return {
		...original,
		record: (...args: Parameters<typeof original.record>) =>
			audit.fail
				? Promise.reject(new Error('audit failed'))
				: original.record(...args),
	};
});

import prisma from '../../src/database';
import { call } from '../helpers/app';
import { type Who, account, api, resetDatabase } from '../helpers/org';

/// The browser extension's own session (phase 3, task 5): opened from a fresh
/// cookie session, used as bearer token on /api/v1 only.

let alice: Who;
let counter = 0;
const next = () => `10.16.0.${++counter}`;

const BROWSER =
	'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36';

beforeEach(async () => {
	audit.fail = false;
	await resetDatabase();
	alice = await account('alice');
});

type Created = { token: string; sessionId: string; userId: string };

const connect = (who: Who) =>
	api('POST', '/api/v1/extension/sessions', who, undefined, {
		'user-agent': BROWSER,
	});

async function connected(who: Who): Promise<Created> {
	const response = await connect(who);
	expect(response.statusCode).toBe(201);
	return response.json<Created>();
}

const bearer = (
	method: 'GET' | 'POST' | 'DELETE',
	url: string,
	token: string
) =>
	call(method, url, {
		remoteAddress: next(),
		headers: { authorization: `Bearer ${token}` },
	});

/// The cookie session of `who`, `minutes` older than now.
const age = (who: Who, minutes: number) =>
	prisma.session.updateMany({
		where: {
			userId: who.id,
			NOT: { userAgent: { startsWith: 'WireVault' } },
		},
		data: { createdAt: new Date(Date.now() - minutes * 60_000) },
	});

test('a fresh cookie session opens an extension session; its token works as bearer on /api/v1', async () => {
	const response = await connect(alice);
	expect(response.statusCode).toBe(201);
	const created = response.json<Created>();
	expect(Object.keys(created).sort()).toEqual([
		'email',
		'name',
		'sessionId',
		'token',
		'userId',
	]);
	// The extension binds the master password unlock to the account.
	expect(created.userId).toBe(alice.id);
	// It names the account in its popup; its token cannot ask /api/auth.
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: alice.id },
	});
	expect(created).toMatchObject({ name: user.name, email: user.email });

	const row = await prisma.session.findUniqueOrThrow({
		where: { id: created.sessionId },
	});
	expect(row.userId).toBe(alice.id);
	expect(row.userAgent).toBe(`WireVault extension; ${BROWSER}`);
	// The signed form the bearer plugin accepts, never the bare token.
	expect(created.token.startsWith(`${row.token}.`)).toBe(true);

	const keys = await bearer('GET', '/api/v1/keys/me', created.token);
	// Recognised: no keys yet (K-NF), not "not signed in" (A-NA).
	expect([keys.statusCode, keys.json().code]).toEqual([404, 'K-NF']);
	const unknown = await bearer('GET', '/api/v1/keys/me', `${row.token}.x`);
	expect(unknown.statusCode).toBe(401);

	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.extension.create' },
	});
	expect(event).toMatchObject({
		actorUserId: alice.id,
		targetType: 'session',
		targetId: created.sessionId,
	});
	expect(JSON.stringify(event)).not.toContain(row.token);
});

test('a cookie session older than 10 minutes gets 403 A-RA and no session', async () => {
	await age(alice, 11);
	const before = await prisma.session.count();
	const response = await connect(alice);
	expect([response.statusCode, response.json().code]).toEqual([403, 'A-RA']);
	expect(await prisma.session.count()).toBe(before);
});

test('without a session: 401', async () => {
	const response = await call('POST', '/api/v1/extension/sessions', {
		remoteAddress: next(),
	});
	expect(response.statusCode).toBe(401);
});

test('an extension session never counts as fresh: it cannot open another one', async () => {
	const { token } = await connected(alice);
	const response = await bearer('POST', '/api/v1/extension/sessions', token);
	expect([response.statusCode, response.json().code]).toEqual([403, 'A-RA']);
});

test('the eleventh extension session ends the oldest; the cookie sessions stay', async () => {
	const web = await prisma.session.count({ where: { userId: alice.id } });
	const first = await connected(alice);
	// Distinct creation times, oldest first.
	await prisma.session.update({
		where: { id: first.sessionId },
		data: { createdAt: new Date(Date.now() - 60_000) },
	});
	const rest: Created[] = [];
	for (let i = 0; i < 10; i++) rest.push(await connected(alice));

	const extension = await prisma.session.findMany({
		where: { userId: alice.id, userAgent: { startsWith: 'WireVault' } },
	});
	expect(extension).toHaveLength(10);
	expect(extension.map((s) => s.id)).not.toContain(first.sessionId);
	expect(
		(await bearer('GET', '/api/v1/keys/me', first.token)).statusCode
	).toBe(401);
	expect(
		(await bearer('GET', '/api/v1/keys/me', rest[9].token)).statusCode
	).toBe(404);
	// The web session is not an extension session.
	expect(await prisma.session.count({ where: { userId: alice.id } })).toBe(
		web + 10
	);
});

test('bearer on /api/auth stays refused, also with the token as cookie', async () => {
	const { token } = await connected(alice);
	const header = await bearer('GET', '/api/auth/get-session', token);
	expect([header.statusCode, header.json().code]).toEqual([403, 'PV-SVC']);

	const name = alice.cookie.match(/([^\s;=]*session_token)=/)![1];
	const asCookie = await call('GET', '/api/auth/get-session', {
		remoteAddress: next(),
		headers: { cookie: `${name}=${token}` },
	});
	expect([asCookie.statusCode, asCookie.json().code]).toEqual([
		403,
		'PV-SVC',
	]);
});

test('DELETE /api/v1/sessions/:id ends it, from the web or from the extension itself', async () => {
	const fromWeb = await connected(alice);
	const listed = await api('GET', '/api/v1/sessions', alice);
	const row = listed
		.json<{ id: string; userAgent: string; current: boolean }[]>()
		.find((s) => s.id === fromWeb.sessionId)!;
	expect(row.current).toBe(false);
	expect(row.userAgent.startsWith('WireVault extension')).toBe(true);
	const revoked = await api(
		'DELETE',
		`/api/v1/sessions/${fromWeb.sessionId}`,
		alice
	);
	expect(revoked.statusCode).toBe(204);
	expect(
		(await bearer('GET', '/api/v1/keys/me', fromWeb.token)).statusCode
	).toBe(401);

	// The extension ends its own session without a possession proof.
	const own = await connected(alice);
	const ended = await bearer(
		'DELETE',
		`/api/v1/sessions/${own.sessionId}`,
		own.token
	);
	expect(ended.statusCode).toBe(204);
	expect(await prisma.session.count({ where: { id: own.sessionId } })).toBe(
		0
	);
	expect(
		await prisma.auditEvent.count({ where: { action: 'session.revoke' } })
	).toBe(2);

	// Without a proof it cannot end any other session.
	const other = await connected(alice);
	const third = await connected(alice);
	const refused = await bearer(
		'DELETE',
		`/api/v1/sessions/${other.sessionId}`,
		third.token
	);
	expect([refused.statusCode, refused.json().code]).toEqual([403, 'K-PR']);
});

test('a connect whose transaction fails leaves no session behind', async () => {
	const before = await prisma.session.count();
	audit.fail = true;
	const response = await connect(alice);
	audit.fail = false;
	expect(response.statusCode).toBe(500);
	expect(await prisma.session.count()).toBe(before);
	expect(
		await prisma.session.count({
			where: { userAgent: { startsWith: 'WireVault extension' } },
		})
	).toBe(0);
});

test('under require-2fa an account without a second factor still disconnects its extension', async () => {
	const own = await connected(alice);
	await prisma.instanceSetting.create({
		data: { key: 'require-2fa', value: 'true' },
	});
	try {
		// Everything else is refused for it.
		const keys = await bearer('GET', '/api/v1/keys/me', own.token);
		expect([keys.statusCode, keys.json().code]).toEqual([403, 'A-2FA']);
		const again = await connect(alice);
		expect([again.statusCode, again.json().code]).toEqual([403, 'A-2FA']);

		const ended = await bearer(
			'DELETE',
			`/api/v1/sessions/${own.sessionId}`,
			own.token
		);
		expect(ended.statusCode).toBe(204);
		expect(
			await prisma.session.count({ where: { id: own.sessionId } })
		).toBe(0);
	} finally {
		await prisma.instanceSetting.deleteMany({
			where: { key: 'require-2fa' },
		});
	}
});
