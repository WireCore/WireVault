import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import { type Who, account, api, resetDatabase } from '../helpers/org';

/// The desktop app's own session (phase 4, task 2): the web page asks for a
/// one-time code bound to a PKCE challenge, the app exchanges it with its
/// verifier for a bearer session on /api/v1.

let alice: Who;
let counter = 0;
const next = () =>
	`10.17.${Math.floor(counter / 250)}.${(counter++ % 250) + 1}`;

const APP = 'WireVault desktop/0.1 (Linux)';

beforeEach(async () => {
	await resetDatabase();
	alice = await account('alice');
});

type Created = {
	token: string;
	sessionId: string;
	userId: string;
	name: string;
	email: string;
};

function pkce() {
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	return { verifier, challenge };
}

const askCode = (who: Who, challenge: string) =>
	api('POST', '/api/v1/desktop/codes', who, { challenge });

async function code(who: Who, challenge: string): Promise<string> {
	const response = await askCode(who, challenge);
	expect(response.statusCode).toBe(201);
	return response.json<{ code: string }>().code;
}

const exchange = (
	payload: unknown,
	remoteAddress = next(),
	headers: Record<string, string> = { 'user-agent': APP }
) =>
	call('POST', '/api/v1/desktop/sessions', {
		remoteAddress,
		payload,
		headers,
	});

async function connected(who: Who): Promise<Created> {
	const { verifier, challenge } = pkce();
	const response = await exchange({
		code: await code(who, challenge),
		verifier,
	});
	expect(response.statusCode).toBe(201);
	return response.json<Created>();
}

const bearer = (
	method: 'GET' | 'POST' | 'DELETE',
	url: string,
	token: string,
	payload?: unknown
) =>
	call(method, url, {
		remoteAddress: next(),
		payload,
		headers: { authorization: `Bearer ${token}` },
	});

const refusedCode = (response: Awaited<ReturnType<typeof exchange>>) =>
	expect([response.statusCode, response.json().code]).toEqual([
		400,
		'DC-CODE',
	]);

test('a fresh cookie session gets a code; only its hash is stored, for 60 s', async () => {
	const { challenge } = pkce();
	const before = Date.now();
	const response = await askCode(alice, challenge);
	expect(response.statusCode).toBe(201);
	const body = response.json<{ code: string }>();
	expect(Object.keys(body)).toEqual(['code']);
	// 32 random bytes, base64url without padding.
	expect(body.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
	expect(Buffer.from(body.code, 'base64url')).toHaveLength(32);

	const rows = await prisma.desktopConnectCode.findMany();
	expect(rows).toHaveLength(1);
	expect(rows[0].userId).toBe(alice.id);
	expect(rows[0].challenge).toBe(challenge);
	expect(Buffer.from(rows[0].codeHash)).toEqual(
		createHash('sha256').update(body.code).digest()
	);
	expect(JSON.stringify(rows)).not.toContain(body.code);
	const lifetime = rows[0].expiresAt.getTime() - before;
	expect(lifetime).toBeGreaterThan(59_000);
	expect(lifetime).toBeLessThanOrEqual(61_000);
});

test('a code needs a fresh cookie session: 403 A-RA when older, 401 without', async () => {
	await prisma.session.updateMany({
		where: { userId: alice.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	const stale = await askCode(alice, pkce().challenge);
	expect([stale.statusCode, stale.json().code]).toEqual([403, 'A-RA']);

	const anonymous = await call('POST', '/api/v1/desktop/codes', {
		remoteAddress: next(),
		payload: { challenge: pkce().challenge },
	});
	expect(anonymous.statusCode).toBe(401);
	expect(await prisma.desktopConnectCode.count()).toBe(0);
});

test('a challenge of the wrong length or with wrong characters is 400', async () => {
	const good = pkce().challenge;
	for (const challenge of [
		good.slice(1),
		`${good}A`,
		`${good.slice(1)}+`,
		`${good.slice(1)}=`,
		`${good.slice(1)}/`,
		'',
		42,
	]) {
		const response = await askCode(alice, challenge as string);
		expect([response.statusCode, response.json().code]).toEqual([
			400,
			'V-IP',
		]);
	}
	expect((await api('POST', '/api/v1/desktop/codes', alice)).statusCode).toBe(
		400
	);
	expect(await prisma.desktopConnectCode.count()).toBe(0);
});

test('the exchange with the right verifier gives a bearer session that works on /api/v1/sync', async () => {
	const { verifier, challenge } = pkce();
	const response = await exchange({
		code: await code(alice, challenge),
		verifier,
	});
	expect(response.statusCode).toBe(201);
	const created = response.json<Created>();
	expect(Object.keys(created).sort()).toEqual([
		'email',
		'name',
		'sessionId',
		'token',
		'userId',
	]);
	expect(created.userId).toBe(alice.id);
	// The app names the account on its unlock screen (its token cannot ask
	// /api/auth).
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: alice.id },
	});
	expect(created).toMatchObject({ name: user.name, email: user.email });

	const row = await prisma.session.findUniqueOrThrow({
		where: { id: created.sessionId },
	});
	expect(row.userId).toBe(alice.id);
	expect(row.userAgent).toBe(`WireVault desktop; ${APP}`);
	expect(created.token.startsWith(`${row.token}.`)).toBe(true);
	// The code is used up.
	expect(await prisma.desktopConnectCode.count()).toBe(0);

	// Recognised; the app unlocks and proves the key like the web app.
	const locked = await bearer('GET', '/api/v1/sync', created.token);
	expect([locked.statusCode, locked.json().code]).toEqual([403, 'K-PR']);
	await prisma.sessionKeyProof.create({
		data: { sessionId: created.sessionId, verifiedAt: new Date() },
	});
	expect(
		(await bearer('GET', '/api/v1/sync', created.token)).statusCode
	).toBe(200);
	const unknown = await bearer('GET', '/api/v1/sync', `${row.token}.x`);
	expect(unknown.statusCode).toBe(401);
});

test('without a user agent the session agent is the bare prefix', async () => {
	const { verifier, challenge } = pkce();
	const response = await exchange(
		{ code: await code(alice, challenge), verifier },
		next(),
		{ 'user-agent': '' }
	);
	expect(response.statusCode).toBe(201);
	const row = await prisma.session.findUniqueOrThrow({
		where: { id: response.json<Created>().sessionId },
	});
	expect(row.userAgent).toBe('WireVault desktop');
});

test('the same code a second time: 400 DC-CODE', async () => {
	const { verifier, challenge } = pkce();
	const once = await code(alice, challenge);
	expect((await exchange({ code: once, verifier })).statusCode).toBe(201);
	refusedCode(await exchange({ code: once, verifier }));
	expect(
		await prisma.session.count({
			where: { userAgent: { startsWith: 'WireVault desktop' } },
		})
	).toBe(1);
});

test('two exchanges of one code at once: only one gets a session', async () => {
	const { verifier, challenge } = pkce();
	const once = await code(alice, challenge);
	const answers = await Promise.all([
		exchange({ code: once, verifier }),
		exchange({ code: once, verifier }),
	]);
	expect(answers.map((a) => a.statusCode).sort()).toEqual([201, 400]);
	expect(
		await prisma.session.count({
			where: { userAgent: { startsWith: 'WireVault desktop' } },
		})
	).toBe(1);
});

test('a wrong verifier: 400 DC-CODE, and the code is used up', async () => {
	const { verifier, challenge } = pkce();
	const once = await code(alice, challenge);
	refusedCode(await exchange({ code: once, verifier: pkce().verifier }));
	expect(await prisma.desktopConnectCode.count()).toBe(0);
	// The right verifier no longer helps.
	refusedCode(await exchange({ code: once, verifier }));
	expect(
		await prisma.session.count({
			where: { userAgent: { startsWith: 'WireVault desktop' } },
		})
	).toBe(0);
});

test('an unknown code: 400 DC-CODE', async () => {
	refusedCode(
		await exchange({
			code: randomBytes(32).toString('base64url'),
			verifier: pkce().verifier,
		})
	);
});

test('after 60 s: 400 DC-CODE, and the code is gone', async () => {
	const { verifier, challenge } = pkce();
	const once = await code(alice, challenge);
	await prisma.desktopConnectCode.updateMany({
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	refusedCode(await exchange({ code: once, verifier }));
	expect(await prisma.desktopConnectCode.count()).toBe(0);
});

test('a malformed code or verifier is 400 V-IP', async () => {
	const { verifier, challenge } = pkce();
	const once = await code(alice, challenge);
	for (const payload of [
		{ code: once },
		{ verifier },
		{ code: once, verifier: verifier.slice(1) },
		{ code: once, verifier: 'a'.repeat(129) },
		{ code: once, verifier: `${verifier}+` },
		{ code: once, verifier: `${verifier}/` },
		{ code: `${once}A`, verifier },
	]) {
		const response = await exchange(payload);
		expect([response.statusCode, response.json().code]).toEqual([
			400,
			'V-IP',
		]);
	}
	// The verifier alphabet is [A-Za-z0-9-._~], 43 to 128 characters.
	refusedCode(
		await exchange({ code: once, verifier: 'aZ09-._~'.repeat(16) })
	);
});

test('the exchange allows 10 calls per minute and address', async () => {
	const address = next();
	const codes: number[] = [];
	for (let i = 0; i < 11; i++) {
		const response = await exchange(
			{
				code: randomBytes(32).toString('base64url'),
				verifier: pkce().verifier,
			},
			address
		);
		codes.push(response.statusCode);
	}
	expect(codes).toEqual([...Array<number>(10).fill(400), 429]);
});

test('expired codes are cleaned up when a new one is created', async () => {
	await code(alice, pkce().challenge);
	await prisma.desktopConnectCode.updateMany({
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	const kept = await code(alice, pkce().challenge);
	const rows = await prisma.desktopConnectCode.findMany();
	expect(rows).toHaveLength(1);
	expect(Buffer.from(rows[0].codeHash)).toEqual(
		createHash('sha256').update(kept).digest()
	);
});

test('the eleventh desktop session ends the oldest and leaves extension sessions alone', async () => {
	const extension = await api('POST', '/api/v1/extension/sessions', alice);
	expect(extension.statusCode).toBe(201);
	const web = await prisma.session.count({ where: { userId: alice.id } });

	const first = await connected(alice);
	await prisma.session.update({
		where: { id: first.sessionId },
		data: { createdAt: new Date(Date.now() - 60_000) },
	});
	const rest: Created[] = [];
	for (let i = 0; i < 10; i++) rest.push(await connected(alice));

	const desktop = await prisma.session.findMany({
		where: {
			userId: alice.id,
			userAgent: { startsWith: 'WireVault desktop' },
		},
	});
	expect(desktop).toHaveLength(10);
	expect(desktop.map((s) => s.id)).not.toContain(first.sessionId);
	expect(
		(await bearer('GET', '/api/v1/keys/me', first.token)).statusCode
	).toBe(401);
	expect(
		(await bearer('GET', '/api/v1/keys/me', rest[9].token)).statusCode
	).toBe(404);
	// The cookie session and the extension session stay.
	expect(await prisma.session.count({ where: { userId: alice.id } })).toBe(
		web + 10
	);
	expect(
		await prisma.session.count({
			where: { id: extension.json<Created>().sessionId },
		})
	).toBe(1);
});

test('the extension trims only extension sessions, not desktop ones', async () => {
	const desktop = await connected(alice);
	for (let i = 0; i < 11; i++) {
		const response = await api('POST', '/api/v1/extension/sessions', alice);
		expect(response.statusCode).toBe(201);
	}
	expect(
		await prisma.session.count({ where: { id: desktop.sessionId } })
	).toBe(1);
});

test('a desktop session is never fresh', async () => {
	const { token } = await connected(alice);
	const codeAgain = await bearer('POST', '/api/v1/desktop/codes', token, {
		challenge: pkce().challenge,
	});
	expect([codeAgain.statusCode, codeAgain.json().code]).toEqual([
		403,
		'A-RA',
	]);
	const extension = await bearer('POST', '/api/v1/extension/sessions', token);
	expect([extension.statusCode, extension.json().code]).toEqual([
		403,
		'A-RA',
	]);
});

test('the exchange records session.desktop.create', async () => {
	const created = await connected(alice);
	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.desktop.create' },
	});
	expect(event).toMatchObject({
		actorUserId: alice.id,
		targetType: 'session',
		targetId: created.sessionId,
		data: { ended: 0 },
	});
	const row = await prisma.session.findUniqueOrThrow({
		where: { id: created.sessionId },
	});
	expect(JSON.stringify(event)).not.toContain(row.token);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'session.extension.create' },
		})
	).toBe(0);
});

test('bearer on /api/auth is refused for a desktop session', async () => {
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

test('the desktop app ends its own session without a proof, but no other', async () => {
	const own = await connected(alice);
	const other = await connected(alice);
	const refused = await bearer(
		'DELETE',
		`/api/v1/sessions/${other.sessionId}`,
		own.token
	);
	expect([refused.statusCode, refused.json().code]).toEqual([403, 'K-PR']);

	const ended = await bearer(
		'DELETE',
		`/api/v1/sessions/${own.sessionId}`,
		own.token
	);
	expect(ended.statusCode).toBe(204);
	expect(await prisma.session.count({ where: { id: own.sessionId } })).toBe(
		0
	);
});
