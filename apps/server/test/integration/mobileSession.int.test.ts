import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import { type Who, account, api, resetDatabase } from '../helpers/org';

/// The mobile app's own session (phase 8, task 2): the desktop connect
/// endpoints with `kind: 'mobile'`. The kind is stored with the code; the
/// exchange cannot change it.

let alice: Who;
let counter = 0;
const next = () =>
	`10.19.${Math.floor(counter / 250)}.${(counter++ % 250) + 1}`;

const APP = 'WireVault mobile/0.1.0 (android)';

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
		headers: { 'user-agent': APP },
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

test('kind mobile gives a mobile session and records session.mobile.create', async () => {
	const created = await connected(alice, 'mobile');
	expect(created.userId).toBe(alice.id);
	// The app names the account on its unlock screen.
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: alice.id },
	});
	expect(created).toMatchObject({ name: user.name, email: user.email });
	expect(await agentOf(created)).toBe(`WireVault mobile; ${APP}`);
	const event = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.mobile.create' },
	});
	expect(event).toMatchObject({
		actorUserId: alice.id,
		targetType: 'session',
		targetId: created.sessionId,
		data: { ended: 0 },
	});
});

test('a code made for mobile is stored as mobile and cannot be redeemed as another kind', async () => {
	const { verifier, challenge } = pkce();
	const code = (await askCode(alice, { challenge, kind: 'mobile' })).json<{
		code: string;
	}>().code;
	expect(
		(await prisma.desktopConnectCode.findMany()).map((r) => r.kind)
	).toEqual(['mobile']);
	// The body's kind is dropped; the stored one counts.
	const response = await exchange({ code, verifier, kind: 'desktop' });
	expect(response.statusCode).toBe(201);
	expect(await agentOf(response.json<Created>())).toBe(
		`WireVault mobile; ${APP}`
	);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'session.desktop.create' },
		})
	).toBe(0);
});

test('a desktop code never gives a mobile session', async () => {
	expect(await agentOf(await connected(alice, 'desktop'))).toBe(
		`WireVault desktop; ${APP}`
	);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'session.mobile.create' },
		})
	).toBe(0);
});

test('a wrong verifier is refused with DC-CODE and burns the code', async () => {
	const { challenge } = pkce();
	const code = (await askCode(alice, { challenge, kind: 'mobile' })).json<{
		code: string;
	}>().code;
	const wrong = await exchange({ code, verifier: pkce().verifier });
	expect([wrong.statusCode, wrong.json().code]).toEqual([400, 'DC-CODE']);
	expect(await prisma.desktopConnectCode.count()).toBe(0);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'session.mobile.create' },
		})
	).toBe(0);
});

test('the eleventh mobile session ends the oldest and leaves desktop and CLI sessions alone', async () => {
	const desktop = await connected(alice, 'desktop');
	const cli = await connected(alice, 'cli');
	const first = await connected(alice, 'mobile');
	await prisma.session.update({
		where: { id: first.sessionId },
		data: { createdAt: new Date(Date.now() - 60_000) },
	});
	for (let i = 0; i < 10; i++) await connected(alice, 'mobile');

	const mobile = await prisma.session.findMany({
		where: {
			userId: alice.id,
			userAgent: { startsWith: 'WireVault mobile' },
		},
	});
	expect(mobile).toHaveLength(10);
	expect(mobile.map((s) => s.id)).not.toContain(first.sessionId);
	for (const other of [desktop, cli])
		expect(
			await prisma.session.count({ where: { id: other.sessionId } })
		).toBe(1);
	const last = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'session.mobile.create' },
		orderBy: { createdAt: 'desc' },
	});
	expect(last.data).toEqual({ ended: 1 });
});

test('a mobile session is never fresh and is refused on /api/auth', async () => {
	const { token } = await connected(alice, 'mobile');
	const bearer = (method: 'GET' | 'POST', url: string) =>
		call(method, url, {
			remoteAddress: next(),
			payload:
				method === 'POST' ? { challenge: pkce().challenge } : undefined,
			headers: { authorization: `Bearer ${token}` },
		});
	const codeAgain = await bearer('POST', '/api/v1/desktop/codes');
	expect([codeAgain.statusCode, codeAgain.json().code]).toEqual([
		403,
		'A-RA',
	]);
	const header = await bearer('GET', '/api/auth/get-session');
	expect([header.statusCode, header.json().code]).toEqual([403, 'PV-SVC']);
});
