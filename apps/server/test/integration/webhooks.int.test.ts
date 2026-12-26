import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
	vi,
} from 'vitest';

vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import { webhookAgent } from '../../src/lib/webhookTarget';
import { record } from '../../src/services/AuditService';
import {
	DISABLE_MS,
	deliverDue,
	GIVE_UP_MS,
} from '../../src/services/WebhookService';
import {
	type Who,
	account,
	api,
	createOrg,
	join,
	resetDatabase,
} from '../helpers/org';
import { selfSigned } from '../helpers/tlsTarget';

/// Phase 6, task 19 (Review Focus 5): SIEM webhooks. A local https target
/// with a self-signed certificate stands in for the SIEM; private targets
/// are allowed (`WEBHOOK_ALLOW_PRIVATE=1`) only where a test says so.

type Hit = { path: string; headers: Record<string, unknown>; body: string };
type Reply = (res: import('node:http').ServerResponse, path: string) => void;

const mail = vi.mocked(sendMail);
let server: Server;
let port = 0;
let hits: Hit[] = [];
let reply: Reply;
let alice: Who; // instance admin, org owner
let bob: Who; // org admin
let carol: Who; // org member
let orgId: string;

beforeAll(async () => {
	const { key, cert } = selfSigned(['DNS:localhost', 'IP:127.0.0.1']);
	// The webhooks' own agent trusts the test certificate.
	webhookAgent.options.ca = cert;
	server = createServer({ key, cert }, (req, res) => {
		let body = '';
		req.on('data', (c: Buffer) => (body += c.toString()));
		req.on('end', () => {
			hits.push({ path: req.url ?? '', headers: req.headers, body });
			reply(res, req.url ?? '');
		});
	});
	await new Promise<void>((r) => server.listen(0, r));
	port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((r) => server.close(r));
});

beforeEach(async () => {
	await resetDatabase();
	hits = [];
	reply = (res) => res.writeHead(200).end('ok');
	mail.mockReset();
	mail.mockResolvedValue(undefined);
	alice = await account('alice');
	bob = await account('bob');
	carol = await account('carol');
	orgId = await createOrg(alice);
	await join(alice, orgId, bob, 'admin');
	await join(alice, orgId, carol, 'member');
	mail.mockClear();
});

afterEach(() => vi.unstubAllEnvs());

const local = (path = '/hook') => `https://localhost:${port}${path}`;
const orgHooks = `/api/v1/orgs/${'{org}'}/webhooks`;
const orgUrl = () => orgHooks.replace('{org}', orgId);

async function createHook(url = local(), by = alice, base = orgUrl()) {
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	const res = await api('POST', base, by, { url });
	vi.unstubAllEnvs();
	expect(res.statusCode).toBe(201);
	return res.json<{ id: string; secret: string }>();
}

const event = (org: string | null, extra: object = {}) =>
	prisma.$transaction((tx) =>
		record(tx, {
			orgId: org,
			actorUserId: alice.id,
			action: 'vault.delete',
			targetType: 'vault',
			targetId: 'vault-1',
			...extra,
		})
	);

const deliveries = (webhookId: string) =>
	prisma.webhookDelivery.findMany({
		where: { webhookId },
		orderBy: { createdAt: 'asc' },
	});

/// Delivers with private targets allowed (the test target is local).
async function deliverLocal() {
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	try {
		return await deliverDue();
	} finally {
		vi.unstubAllEnvs();
	}
}

test('owners and admins create a webhook; the secret is shown once and stored encrypted', async () => {
	const created = await createHook(local(), bob);
	expect(created.secret).toMatch(/^wvh_[A-Za-z0-9_-]{43}$/);
	const row = await prisma.webhook.findUniqueOrThrow({
		where: { id: created.id },
	});
	expect(row.secret).not.toContain(created.secret);
	const listed = await api('GET', orgUrl(), alice);
	expect(listed.statusCode).toBe(200);
	expect(listed.body).not.toContain(created.secret);
	expect(listed.json()).toMatchObject([
		{ id: created.id, url: local(), enabled: true },
	]);
	// A member is no manager; someone outside sees no organisation.
	expect((await api('GET', orgUrl(), carol)).statusCode).toBe(403);
	expect(
		(await api('POST', orgUrl(), carol, { url: local() })).statusCode
	).toBe(403);
	const dave = await account('dave');
	expect((await api('GET', orgUrl(), dave)).statusCode).toBe(404);
	// The audit log has it.
	expect(
		await prisma.auditEvent.count({
			where: { orgId, action: 'webhook.create' },
		})
	).toBe(1);
});

test('creating refuses http, private and loopback targets and names that resolve to them', async () => {
	for (const [url, code] of [
		['http://example.com/hook', 'WH-URL'],
		['https://user:pw@example.com/hook', 'WH-URL'],
		['https://127.0.0.1/hook', 'WH-PRIV'],
		['https://10.0.0.1/hook', 'WH-PRIV'],
		['https://[::1]/hook', 'WH-PRIV'],
		['https://[fe80::1]/hook', 'WH-PRIV'],
		['https://[::ffff:127.0.0.1]/hook', 'WH-PRIV'],
		['https://169.254.169.254/latest', 'WH-PRIV'],
		[local(), 'WH-PRIV'],
		['https://does-not-exist.invalid/hook', 'WH-DNS'],
		['https://8.8.8.8:22/hook', 'WH-PORT'],
		['https://8.8.8.8:80/hook', 'WH-PORT'],
		['https://8.8.8.8:1023/hook', 'WH-PORT'],
	]) {
		const res = await api('POST', orgUrl(), alice, { url });
		expect(res.statusCode, url).toBe(400);
		expect(res.json().code, url).toBe(code);
	}
	expect(await prisma.webhook.count()).toBe(0);
});

test('WEBHOOK_ALLOW_PRIVATE=1 still refuses link-local and 0.0.0.0/8; ports 443 and 1024+ pass', async () => {
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	for (const url of [
		'https://169.254.169.254/latest',
		'https://[::ffff:169.254.169.254]/latest',
		'https://[fe80::1]/hook',
		'https://0.0.0.0:8443/hook',
		// The same carried in IPv6: NAT64, 6to4, IPv4-compatible, `::`.
		'https://[64:ff9b::a9fe:a9fe]/latest',
		'https://[64:ff9b::a00:1]/hook',
		'https://[2002:a9fe:a9fe::1]/latest',
		'https://[::a9fe:a9fe]/latest',
		'https://[::]:8443/hook',
	]) {
		const res = await api('POST', orgUrl(), alice, { url });
		expect(res.statusCode, url).toBe(400);
		expect(res.json().code, url).toBe('WH-PRIV');
	}
	for (const url of [
		'https://10.0.0.1/hook',
		'https://10.0.0.1:1024/x',
		'https://[::1]:8443/hook',
	]) {
		expect(
			(await api('POST', orgUrl(), alice, { url })).statusCode,
			url
		).toBe(201);
	}
});

test('five webhooks per scope at most', async () => {
	for (let i = 0; i < 5; i++) await createHook();
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	const res = await api('POST', orgUrl(), alice, { url: local() });
	expect(res.statusCode).toBe(409);
	expect(res.json().code).toBe('WH-LIM');
});

test('the outbox row is written in the transaction of the event: a rollback sends nothing', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await expect(
		prisma.$transaction(async (tx) => {
			await record(tx, {
				orgId,
				actorUserId: alice.id,
				action: 'vault.delete',
			});
			throw new Error('rolled back');
		})
	).rejects.toThrow('rolled back');
	expect(await deliveries(id)).toEqual([]);
	await event(orgId);
	expect(await deliveries(id)).toHaveLength(1);
});

test('the outbox times are UTC even when the database session runs in another time zone', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await prisma.$transaction(async (tx) => {
		await tx.$executeRaw`SET time_zone = '+05:00'`;
		try {
			await record(tx, {
				orgId,
				actorUserId: alice.id,
				action: 'vault.delete',
			});
		} finally {
			// The pooled connection outlives the test.
			await tx.$executeRaw`SET time_zone = DEFAULT`;
		}
	});
	const [row] = await deliveries(id);
	expect(Math.abs(+row.createdAt - Date.now())).toBeLessThan(5_000);
	expect(Math.abs(+row.nextAt - Date.now())).toBeLessThan(5_000);
});

test('an org webhook gets its org events only, the instance webhook the events without an org', async () => {
	const org = await createHook();
	const instance = await createHook(local(), alice, '/api/v1/admin/webhooks');
	const otherOrg = await createOrg(bob);
	await prisma.webhookDelivery.deleteMany();
	await event(orgId);
	await event(otherOrg);
	await event(null, { action: 'user.export' });
	const kinds = async (id: string) =>
		(await deliveries(id)).map(
			(d) => (JSON.parse(d.body) as { kind: string; orgId: string }).kind
		);
	expect(await kinds(org.id)).toEqual(['vault.delete']);
	expect(await kinds(instance.id)).toEqual(['user.export']);
	// Only the instance admin manages the instance webhook.
	expect((await api('GET', '/api/v1/admin/webhooks', bob)).statusCode).toBe(
		403
	);
});

test('a delivery is signed and verifiable, and carries no free text of the event', async () => {
	const { id, secret } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await event(orgId, {
		data: { vaultId: 'vault-1', name: 'Bank logins', note: 'hunter2' },
	});
	expect(await deliverLocal()).toBe(1);
	expect(hits).toHaveLength(1);
	const [hit] = hits;
	const timestamp = String(hit.headers['x-wirevault-timestamp']);
	expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(60);
	const expected =
		'sha256=' +
		createHmac('sha256', secret)
			.update(`${timestamp}.${hit.body}`)
			.digest('hex');
	expect(hit.headers['x-wirevault-signature']).toBe(expected);
	expect(hit.headers['content-type']).toBe('application/json');
	const body = JSON.parse(hit.body) as Record<string, unknown>;
	expect(Object.keys(body).sort()).toEqual(
		[
			'actorId',
			'id',
			'ip',
			'kind',
			'orgId',
			'related',
			'target',
			'time',
		].sort()
	);
	expect(body.related).toEqual({ vaultId: 'vault-1' });
	expect(hit.body).not.toContain('Bank');
	expect(hit.body).not.toContain('hunter2');
	const [row] = await deliveries(id);
	expect(row).toMatchObject({
		state: 'delivered',
		status: 200,
		error: null,
		attempts: 1,
	});
});

test('a target that resolves to a private address at delivery time is refused without a request', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await event(orgId);
	// Without WEBHOOK_ALLOW_PRIVATE: `localhost` is loopback after the lookup.
	await deliverDue();
	expect(hits).toEqual([]);
	const [row] = await deliveries(id);
	expect(row).toMatchObject({
		state: 'pending',
		error: 'private',
		attempts: 1,
	});
	// The same for an IP literal.
	await prisma.webhook.update({
		where: { id },
		data: { url: `https://127.0.0.1:${port}/hook` },
	});
	await prisma.webhookDelivery.update({
		where: { id: row.id },
		data: { nextAt: new Date() },
	});
	await deliverDue();
	expect(hits).toEqual([]);
});

test('a redirect (to a private address) is not followed and counts as failed', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	reply = (res, path) =>
		path === '/hook'
			? res
					.writeHead(302, {
						location: `https://127.0.0.1:${port}/internal`,
					})
					.end()
			: res.writeHead(200).end();
	await event(orgId);
	await deliverLocal();
	expect(hits.map((h) => h.path)).toEqual(['/hook']);
	const [row] = await deliveries(id);
	expect(row).toMatchObject({
		state: 'pending',
		status: 302,
		error: 'redirect',
	});
});

test('a 500 is retried with backoff and starts the failing time; a success ends it', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	reply = (res) => res.writeHead(500).end('boom');
	await event(orgId);
	const before = Date.now();
	await deliverLocal();
	let [row] = await deliveries(id);
	expect(row).toMatchObject({
		state: 'pending',
		status: 500,
		error: 'status',
		attempts: 1,
	});
	expect(+row.nextAt - before).toBeGreaterThanOrEqual(60_000);
	expect(+row.nextAt - before).toBeLessThan(70_000);
	expect(
		(await prisma.webhook.findUniqueOrThrow({ where: { id } })).failingSince
	).not.toBeNull();
	// Not due yet: nothing happens.
	await deliverLocal();
	expect(hits).toHaveLength(1);
	reply = (res) => res.writeHead(204).end();
	await prisma.webhookDelivery.update({
		where: { id: row.id },
		data: { nextAt: new Date() },
	});
	await deliverLocal();
	[row] = await deliveries(id);
	expect(row).toMatchObject({ state: 'delivered', status: 204, attempts: 2 });
	expect(
		(await prisma.webhook.findUniqueOrThrow({ where: { id } })).failingSince
	).toBeNull();
});

test('a hanging target times out after 10 seconds; the action that recorded the event never waits', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	reply = () => undefined; // never answers
	const started = Date.now();
	const res = await api('PATCH', `${orgUrl()}/${id}`, alice, {
		enabled: true,
	});
	expect(res.statusCode).toBe(204);
	expect(Date.now() - started).toBeLessThan(5_000);
	expect(await deliveries(id)).toHaveLength(1);
	const t0 = Date.now();
	await deliverLocal();
	expect(Date.now() - t0).toBeGreaterThanOrEqual(9_500);
	const [row] = await deliveries(id);
	expect(row).toMatchObject({ state: 'pending', error: 'timeout' });
}, 30_000);

test('an event is given up 24 hours after it happened', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	reply = (res) => res.writeHead(503).end();
	await event(orgId);
	await prisma.webhookDelivery.updateMany({
		data: { createdAt: new Date(Date.now() - GIVE_UP_MS + 30_000) },
	});
	await deliverLocal();
	const [row] = await deliveries(id);
	expect(row).toMatchObject({ state: 'failed', status: 503 });
});

test('after three days of failures the webhook is switched off and the admins are mailed', async () => {
	const { id } = await createHook(local('/hook?token=s3cret'));
	await prisma.webhookDelivery.deleteMany();
	reply = (res) => res.writeHead(500).end();
	await prisma.webhook.update({
		where: { id },
		data: { failingSince: new Date(Date.now() - DISABLE_MS - 60_000) },
	});
	await event(orgId);
	await event(orgId);
	// Both events have used up their 24 hours of retries.
	await prisma.webhookDelivery.updateMany({
		data: { createdAt: new Date(Date.now() - GIVE_UP_MS + 30_000) },
	});
	await deliverLocal();
	const hook = await prisma.webhook.findUniqueOrThrow({ where: { id } });
	expect(hook.enabled).toBe(false);
	expect((await deliveries(id)).map((d) => d.state)).toEqual([
		'failed',
		'failed',
	]);
	// Owner and admin, once each; not the member.
	expect(mail.mock.calls.map((c) => c[0]).sort()).toEqual([
		'alice@example.com',
		'bob@example.com',
	]);
	const [, subject, html] = mail.mock.calls[0];
	expect(subject).toBe('A WireVault webhook was switched off');
	expect(html).toContain(`localhost:${port}`);
	expect(html).not.toContain('s3cret');
	expect(
		await prisma.auditEvent.count({
			where: { orgId, action: 'webhook.disable', actorUserId: null },
		})
	).toBe(1);
	// Off: new events are not queued.
	await event(orgId);
	expect(await deliveries(id)).toHaveLength(2);
	// On again: the three days start anew.
	expect(
		(await api('PATCH', `${orgUrl()}/${id}`, alice, { enabled: true }))
			.statusCode
	).toBe(204);
	expect(
		await prisma.webhook.findUniqueOrThrow({ where: { id } })
	).toMatchObject({ enabled: true, failingSince: null });
});

test('two workers deliver a row once', async () => {
	await createHook();
	await prisma.webhookDelivery.deleteMany();
	await event(orgId);
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	await Promise.all([deliverDue(), deliverDue(), deliverDue()]);
	expect(hits).toHaveLength(1);
});

test('the test event goes through the outbox at once and answers the result', async () => {
	const { id } = await createHook();
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	const res = await api('POST', `${orgUrl()}/${id}/test`, bob);
	expect(res.statusCode).toBe(200);
	expect(res.json()).toMatchObject({
		kind: 'webhook.test',
		state: 'delivered',
		status: 200,
		attempts: 1,
	});
	expect(JSON.parse(hits[0].body)).toMatchObject({
		kind: 'webhook.test',
		orgId,
		actorId: bob.id,
		target: { type: 'webhook', id },
	});
	reply = (res) => res.writeHead(500).end();
	const failed = await api('POST', `${orgUrl()}/${id}/test`, bob);
	expect(failed.json()).toMatchObject({
		state: 'pending',
		status: 500,
		error: 'status',
	});
	// The list shows the last deliveries, newest first.
	const [listed] = (await api('GET', orgUrl(), alice)).json<
		{ deliveries: { status: number }[] }[]
	>();
	expect(listed.deliveries.map((d) => d.status).slice(0, 2)).toEqual([
		500, 200,
	]);
});

test('a round delivers every waiting row, a hundred at a time, without waiting for the next tick', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await prisma.webhookDelivery.createMany({
		data: Array.from({ length: 230 }, () => ({
			webhookId: id,
			body: JSON.stringify({ kind: 'vault.delete' }),
		})),
	});
	expect(await deliverLocal()).toBe(230);
	expect(hits).toHaveLength(230);
	expect(
		await prisma.webhookDelivery.count({ where: { state: 'delivered' } })
	).toBe(230);
	expect(await deliverLocal()).toBe(0);
});

test('a webhook created right before an event gets that event, even in a transaction that began earlier', async () => {
	// Nothing yet: the scope's first events (and an earlier "none" answer).
	await event(orgId);
	await prisma.$transaction(async (tx) => {
		await tx.auditEvent.count(); // the snapshot of this transaction starts here
		await createHook();
		await record(tx, {
			orgId,
			actorUserId: alice.id,
			action: 'vault.delete',
			targetType: 'vault',
			targetId: 'vault-2',
		});
	});
	const [hook] = await prisma.webhook.findMany({ where: { orgId } });
	const rows = await deliveries(hook.id);
	// Its own creation event and the one recorded in the older transaction.
	expect(rows.map((r) => JSON.parse(r.body).kind).sort()).toEqual([
		'vault.delete',
		'webhook.create',
	]);
});

test('a lease runs from the real time, not from the start of a long round', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	const long = Date.now() - 30 * 60_000;
	await prisma.webhookDelivery.create({
		data: {
			webhookId: id,
			body: JSON.stringify({ kind: 'vault.delete' }),
			nextAt: new Date(long - 60_000),
		},
	});
	reply = (res) => void setTimeout(() => res.writeHead(200).end(), 600);
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	// A round whose clock started 30 minutes ago and is still going.
	const round = deliverDue(new Date(long));
	await new Promise((r) => setTimeout(r, 300));
	const [row] = await deliveries(id);
	expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
	expect(await round).toBe(1);
});

test('switching off and deleting need a manager and are audited', async () => {
	const { id } = await createHook();
	expect(
		(await api('PATCH', `${orgUrl()}/${id}`, carol, { enabled: false }))
			.statusCode
	).toBe(403);
	expect(
		(await api('PATCH', `${orgUrl()}/${id}`, bob, { enabled: false }))
			.statusCode
	).toBe(204);
	expect((await api('DELETE', `${orgUrl()}/${id}`, bob)).statusCode).toBe(
		204
	);
	expect(await prisma.webhook.count()).toBe(0);
	// A webhook of another scope is not found.
	const instance = await createHook(local(), alice, '/api/v1/admin/webhooks');
	expect(
		(await api('DELETE', `${orgUrl()}/${instance.id}`, alice)).statusCode
	).toBe(404);
	expect(
		(
			await prisma.auditEvent.findMany({
				where: { orgId, targetType: 'webhook' },
				orderBy: { createdAt: 'asc' },
			})
		).map((e) => e.action)
	).toEqual(['webhook.create', 'webhook.update', 'webhook.delete']);
});

test('an unreadable secret (BETTER_AUTH_SECRET changed) is its own error class, without a request', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await prisma.webhook.update({
		where: { id },
		data: { secret: 'not-a-ciphertext' },
	});
	await event(orgId);
	await deliverLocal();
	expect(hits).toEqual([]);
	const [row] = await deliveries(id);
	expect(row).toMatchObject({ state: 'pending', error: 'secret' });
});

const DAY = 24 * 3_600_000;
const age = (ms: number) =>
	prisma.webhookDelivery.updateMany({
		where: { state: 'pending' },
		data: { createdAt: new Date(Date.now() - ms) },
	});

test('a dead webhook with an event every two days is switched off once an event runs out of retries after three days', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	reply = (res) => res.writeHead(503).end();
	// Day 0: the first event fails until its retries are used up.
	await event(orgId);
	await age(GIVE_UP_MS - 30_000);
	await deliverLocal();
	let hook = await prisma.webhook.findUniqueOrThrow({ where: { id } });
	expect(hook).toMatchObject({ enabled: true });
	expect(hook.failingSince).not.toBeNull();
	// Given up, the failing time stays: back-date it to day 0.
	await prisma.webhook.update({
		where: { id },
		data: { failingSince: new Date(Date.now() - 4 * DAY) },
	});
	// Day 2-4: the next event; its first failure does not switch off.
	await event(orgId);
	await deliverLocal();
	hook = await prisma.webhook.findUniqueOrThrow({ where: { id } });
	expect(hook.enabled).toBe(true);
	expect(mail).not.toHaveBeenCalled();
	// It runs out of retries: off, one mail each to owner and admin.
	await age(GIVE_UP_MS - 30_000);
	await prisma.webhookDelivery.updateMany({
		where: { state: 'pending' },
		data: { nextAt: new Date() },
	});
	await deliverLocal();
	hook = await prisma.webhook.findUniqueOrThrow({ where: { id } });
	expect(hook.enabled).toBe(false);
	expect(mail.mock.calls.map((c) => c[0]).sort()).toEqual([
		'alice@example.com',
		'bob@example.com',
	]);
});

test('after a quiet time with an old failing time, a failure that a retry heals switches nothing off and ends the failing time', async () => {
	const { id } = await createHook();
	await prisma.webhookDelivery.deleteMany();
	await prisma.webhook.update({
		where: { id },
		data: { failingSince: new Date(Date.now() - 5 * DAY) },
	});
	reply = (res) => res.writeHead(500).end();
	await event(orgId);
	await deliverLocal();
	let hook = await prisma.webhook.findUniqueOrThrow({ where: { id } });
	expect(hook.enabled).toBe(true);
	expect((await deliveries(id))[0]).toMatchObject({ state: 'pending' });
	reply = (res) => res.writeHead(200).end();
	await prisma.webhookDelivery.updateMany({ data: { nextAt: new Date() } });
	await deliverLocal();
	hook = await prisma.webhook.findUniqueOrThrow({ where: { id } });
	expect(hook).toMatchObject({ enabled: true, failingSince: null });
	expect((await deliveries(id))[0]).toMatchObject({ state: 'delivered' });
	expect(mail).not.toHaveBeenCalled();
});

test('a failed test event on a webhook switched off by hand is given up, not retried', async () => {
	const { id } = await createHook();
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	expect(
		(await api('PATCH', `${orgUrl()}/${id}`, alice, { enabled: false }))
			.statusCode
	).toBe(204);
	reply = (res) => res.writeHead(500).end();
	const res = await api('POST', `${orgUrl()}/${id}/test`, alice);
	expect(res.json()).toMatchObject({ state: 'failed', status: 500 });
});
