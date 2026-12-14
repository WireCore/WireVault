import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import { type Who, account, api, resetDatabase } from '../helpers/org';

/// The CLI's own session (phase 5, task 2): the desktop connect endpoints
/// with `kind: 'cli'`. The kind is chosen when the code is made and stored
/// with it; the exchange cannot change it.

let alice: Who;
let counter = 0;
const next = () =>
	`10.18.${Math.floor(counter / 250)}.${(counter++ % 250) + 1}`;

const CLI = 'WireVault CLI/0.1.0 (linux)';

beforeEach(async () => {
	await resetDatabase();
	alice = await account('alice');
});

type Created = { token: string; sessionId: string; userId: string };

function pkce() {
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	return { verifier, challenge };
}

const askCode = (who: Who, body: Record<string, unknown>) =>
	api('POST', '/api/v1/desktop/codes', who, body);

const exchange = (payload: unknown) =>
	call('POST', '/api/v1/desktop/sessions', {
		remoteAddress: next(),
		payload,
		headers: { 'user-agent': CLI },
	});

async function connected(who: Who, kind?: string): Promise<Created> {
	const { verifier, challenge } = pkce();
	const asked = await askCode(
		who,
		kind ? { challenge, kind } : { challenge }
	);
	expect(asked.statusCode).toBe(201);
	const response = await exchange({
		code: asked.json<{ code: string }>().code,
		verifier,
	});
	expect(response.statusCode).toBe(201);
	return response.json<Created>();
}

const agentOf = async (created: Created) =>
	(
		await prisma.session.findUniqueOrThrow({
			where: { id: created.sessionId },
		})
	).userAgent;

const bearer = (method: 'GET' | 'POST', url: string, token: string) =>
	call(method, url, {
		remoteAddress: next(),
		payload:
			method === 'POST' ? { challenge: pkce().challenge } : undefined,
		headers: { authorization: `Bearer ${token}` },
	});

test('kind cli gives a CLI session and records session.cli.create', async () => {
	const created = await connected(alice, 'cli');
	expect(created.userId).toBe(alice.id);
	expect(await agentOf(created)).toBe(`WireVault CLI; ${CLI}`);
	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.cli.create' },
	});
	expect(event).toMatchObject({
		actorUserId: alice.id,
		targetType: 'session',
		targetId: created.sessionId,
		data: { ended: 0 },
	});
	expect(
		await prisma.auditEvent.count({
			where: { action: 'session.desktop.create' },
		})
	).toBe(0);
});

test('without kind, or with kind desktop, the session is a desktop one', async () => {
	expect(await agentOf(await connected(alice))).toBe(
		`WireVault desktop; ${CLI}`
	);
	expect(await agentOf(await connected(alice, 'desktop'))).toBe(
		`WireVault desktop; ${CLI}`
	);
});

test('another kind is 400 V-IP and makes no code', async () => {
	for (const kind of ['extension', 'CLI', '', 42, null]) {
		const response = await askCode(alice, {
			challenge: pkce().challenge,
			kind,
		});
		expect([response.statusCode, response.json().code]).toEqual([
			400,
			'V-IP',
		]);
	}
	expect(await prisma.desktopConnectCode.count()).toBe(0);
});

test('the exchange takes the kind from the code, not from its body', async () => {
	const { verifier, challenge } = pkce();
	const asked = await askCode(alice, { challenge });
	const code = asked.json<{ code: string }>().code;
	const rows = await prisma.desktopConnectCode.findMany();
	expect(rows.map((r) => r.kind)).toEqual(['desktop']);

	// Fastify drops the unknown field; the code's own kind counts.
	const response = await exchange({ code, verifier, kind: 'cli' });
	expect(response.statusCode).toBe(201);
	expect(await agentOf(response.json<Created>())).toBe(
		`WireVault desktop; ${CLI}`
	);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'session.cli.create' },
		})
	).toBe(0);
});

test('the eleventh CLI session ends the oldest and leaves desktop sessions alone', async () => {
	const desktop = await connected(alice, 'desktop');
	const first = await connected(alice, 'cli');
	await prisma.session.update({
		where: { id: first.sessionId },
		data: { createdAt: new Date(Date.now() - 60_000) },
	});
	for (let i = 0; i < 10; i++) await connected(alice, 'cli');

	const cli = await prisma.session.findMany({
		where: { userId: alice.id, userAgent: { startsWith: 'WireVault CLI' } },
	});
	expect(cli).toHaveLength(10);
	expect(cli.map((s) => s.id)).not.toContain(first.sessionId);
	expect(
		await prisma.session.count({ where: { id: desktop.sessionId } })
	).toBe(1);
	const last = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.cli.create' },
		orderBy: { createdAt: 'desc' },
	});
	expect(last.data).toEqual({ ended: 1 });
});

test('desktop sessions do not trim CLI sessions', async () => {
	const cli = await connected(alice, 'cli');
	for (let i = 0; i < 11; i++) await connected(alice, 'desktop');
	expect(await prisma.session.count({ where: { id: cli.sessionId } })).toBe(
		1
	);
});

test('a CLI session is never fresh and is refused on /api/auth', async () => {
	const created = await connected(alice, 'cli');
	expect(await agentOf(created)).toBe(`WireVault CLI; ${CLI}`);
	const { token } = created;
	const codeAgain = await bearer('POST', '/api/v1/desktop/codes', token);
	expect([codeAgain.statusCode, codeAgain.json().code]).toEqual([
		403,
		'A-RA',
	]);
	const header = await bearer('GET', '/api/auth/get-session', token);
	expect([header.statusCode, header.json().code]).toEqual([403, 'PV-SVC']);
});
