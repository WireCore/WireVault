import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import app from 'index';
import prisma from 'database';
import { BETTER_AUTH_SECRET, PUBLIC_URL, SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { sendTemplatedMail } from 'lib/mails';
import { checkTarget, errorClass, post, TargetError } from 'lib/webhookTarget';
import { authRequest, record } from 'services/AuditService';
import { assertWritable } from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/// SIEM webhooks (phase 6): an organisation's owners and admins, or the
/// instance admin (`orgId` null), have the audit events sent to an `https`
/// endpoint. The events go into an outbox (`WebhookDelivery`) in the
/// transaction that records them; `deliverDue` posts them, signed, retries
/// with backoff for up to 24 hours and switches a webhook off after three
/// days of failures.

const MAX_HOOKS = 5;
// Longer than an attempt, waits for a DNS lookup included.
const LEASE_MS = 5 * 60_000;
const BATCH = 100;
const SHOWN = 20;
/// Waits after the 1st, 2nd, ... failed attempt; the last one repeats.
export const BACKOFF_MS = [1, 5, 15, 60, 120, 240].map((m) => m * 60_000);
export const GIVE_UP_MS = 24 * 3_600_000;
export const DISABLE_MS = 3 * 24 * 3_600_000;
const KEEP_MS = 7 * 24 * 3_600_000;

/// The ids in an event's `data` that go out, as `related`; nothing else of
/// `data` does (it may hold free text).
const RELATED = [
	'itemId',
	'attachmentId',
	'vaultId',
	'teamId',
	'memberId',
	'tokenId',
	'contactId',
	'submissionId',
] as const;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const id = (value: unknown) =>
	typeof value === 'string' && ID.test(value) ? value : null;

type Event = {
	id: string;
	orgId: string | null;
	actorUserId: string | null;
	action: string;
	targetType: string | null;
	targetId: string | null;
	data?: Prisma.JsonValue | null;
	ip: string | null;
	createdAt: Date;
};

/// The JSON that goes out for an audit event: an explicit allow-list
/// (kind, time, actor id, target ids, IP), never `data` itself or the user
/// agent.
export function payload(e: Event) {
	const data = (
		e.data && typeof e.data === 'object' && !Array.isArray(e.data)
			? e.data
			: {}
	) as Record<string, unknown>;
	const related: Record<string, string> = {};
	for (const key of RELATED) {
		// eslint-disable-next-line security/detect-object-injection
		const value = id(data[key]);
		// eslint-disable-next-line security/detect-object-injection
		if (value) related[key] = value;
	}
	return {
		id: e.id,
		kind: e.action,
		time: e.createdAt.toISOString(),
		orgId: e.orgId,
		actorId: e.actorUserId,
		target: e.targetType
			? { type: e.targetType, id: id(e.targetId) }
			: null,
		related,
		ip: e.ip,
	};
}

/// `X-WireVault-Signature`: HMAC-SHA256 over `<timestamp>.<body>`.
export const sign = (secret: string, timestamp: string, body: string) =>
	'sha256=' +
	createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

/// When to try again after `attempts` failed ones, or null once that would
/// be more than 24 hours after the event.
export function nextAttempt(createdAt: Date, attempts: number, at: Date) {
	const wait = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1];
	const next = new Date(+at + wait);
	return +next - +createdAt <= GIVE_UP_MS ? next : null;
}

/// Scopes that had no enabled webhook, until when: most orgs have none, so
/// an event costs no extra query. Only "none" is kept: a stale "some" could
/// point at a deleted webhook and fail the event's transaction. A webhook
/// created or switched on in this process is seen at once, one from another
/// process within `NO_HOOKS_MS`.
const NO_HOOKS_MS = 60_000;
const noHooks = new Map<string, number>();
const forgetNoHooks = (orgId: string | null) => noHooks.delete(orgId ?? '');

/// Puts `event` into the outbox of every enabled webhook of its scope, with
/// `tx`, the transaction of the event: a rolled-back change sends nothing.
export async function enqueue(tx: Tx, event: Event) {
	const scope = event.orgId ?? '';
	if ((noHooks.get(scope) ?? 0) > Date.now()) return;
	const hooks = await tx.webhook.findMany({
		where: { orgId: event.orgId, enabled: true },
		select: { id: true },
	});
	if (!hooks.length) {
		// shortcut: no pruning of expired scopes, only a cap; the map holds
		// one small entry per org that had an event.
		if (noHooks.size >= 10_000) noHooks.clear();
		noHooks.set(scope, Date.now() + NO_HOOKS_MS);
		return;
	}
	const body = JSON.stringify(payload(event));
	await tx.webhookDelivery.createMany({
		data: hooks.map((h) => ({ webhookId: h.id, body })),
	});
}

const notFound = () => new HttpError(404, ErrorCodes.WEBHOOK_NOT_FOUND);
const TARGET_CODES = {
	url: ErrorCodes.WEBHOOK_URL,
	port: ErrorCodes.WEBHOOK_PORT,
	dns: ErrorCodes.WEBHOOK_DNS,
	private: ErrorCodes.WEBHOOK_PRIVATE,
} as const;

const kindOf = (body: string) => {
	try {
		const { kind } = JSON.parse(body) as { kind?: unknown };
		return typeof kind === 'string' ? kind : '';
	} catch {
		return '';
	}
};

const deliveryDto = (d: {
	id: string;
	body: string;
	state: string;
	attempts: number;
	status: number | null;
	error: string | null;
	lastAt: Date | null;
	nextAt: Date;
	createdAt: Date;
}) => ({
	id: d.id,
	kind: kindOf(d.body),
	state: d.state,
	attempts: d.attempts,
	status: d.status,
	error: d.error,
	lastAt: d.lastAt,
	nextAt: d.state === 'pending' ? d.nextAt : null,
	createdAt: d.createdAt,
});

/// The webhooks of a scope with their last deliveries; the secret never.
export async function list(orgId: string | null) {
	const hooks = await prisma.webhook.findMany({
		where: { orgId },
		orderBy: { createdAt: 'asc' },
		include: {
			deliveries: { orderBy: { createdAt: 'desc' }, take: SHOWN },
		},
	});
	return hooks.map((h) => ({
		id: h.id,
		url: h.url,
		enabled: h.enabled,
		failingSince: h.failingSince,
		createdAt: h.createdAt,
		deliveries: h.deliveries.map(deliveryDto),
	}));
}

const audit = (
	tx: Tx,
	orgId: string | null,
	actorUserId: string | null,
	action: 'webhook.create' | 'webhook.update' | 'webhook.delete',
	webhookId: string,
	data?: Record<string, unknown>
) =>
	record(tx, {
		orgId,
		actorUserId,
		action,
		targetType: 'webhook',
		targetId: webhookId,
		data,
		request: authRequest.getStore(),
	});

/// A new webhook. The URL must pass the target check now (400 WH-URL,
/// WH-DNS, WH-PRIV) and does so again on every delivery. The secret is
/// answered this once. 409 WH-LIM at five per scope.
export async function create(
	actorUserId: string,
	orgId: string | null,
	url: string
) {
	await checkTarget(url).catch((error: unknown) => {
		if (error instanceof TargetError) {
			throw new HttpError(400, TARGET_CODES[error.code]);
		}
		throw error;
	});
	const secret = `wvh_${randomBytes(32).toString('base64url')}`;
	const sealed = await symmetricEncrypt({
		key: BETTER_AUTH_SECRET!,
		data: secret,
	});
	const hook = await prisma.$transaction(async (tx) => {
		// The scope's rows locked, so that two creates cannot pass the limit.
		await tx.$queryRaw`SELECT id FROM Webhook WHERE orgId <=> ${orgId} FOR UPDATE`;
		// A suspended org adds no outbound target (409 WC-SUS).
		if (orgId) await assertWritable(tx, { orgId });
		if ((await tx.webhook.count({ where: { orgId } })) >= MAX_HOOKS) {
			throw new HttpError(409, ErrorCodes.WEBHOOK_LIMIT);
		}
		const created = await tx.webhook.create({
			data: { orgId, url, secret: sealed },
		});
		await audit(tx, orgId, actorUserId, 'webhook.create', created.id);
		return created;
	});
	forgetNoHooks(orgId);
	return {
		id: hook.id,
		url: hook.url,
		enabled: hook.enabled,
		failingSince: null,
		createdAt: hook.createdAt,
		deliveries: [],
		secret,
	};
}

const find = async (orgId: string | null, webhookId: string) => {
	const hook = await prisma.webhook.findFirst({
		where: { id: webhookId, orgId },
	});
	if (!hook) throw notFound();
	return hook;
};

/// Switches a webhook on or off. Off gives up what is still pending; on
/// starts the three days anew.
export async function setEnabled(
	actorUserId: string,
	orgId: string | null,
	webhookId: string,
	enabled: boolean
) {
	await find(orgId, webhookId);
	await prisma.$transaction(async (tx) => {
		// Off and delete stay allowed while suspended, on does not.
		if (orgId && enabled) await assertWritable(tx, { orgId });
		await tx.webhook.update({
			where: { id: webhookId },
			data: { enabled, failingSince: null },
		});
		if (!enabled) await giveUp(tx, webhookId);
		await audit(tx, orgId, actorUserId, 'webhook.update', webhookId, {
			enabled,
		});
	});
	forgetNoHooks(orgId);
}

const giveUp = (tx: Tx, webhookId: string) =>
	tx.webhookDelivery.updateMany({
		where: { webhookId, state: 'pending' },
		data: { state: 'failed' },
	});

export async function remove(
	actorUserId: string,
	orgId: string | null,
	webhookId: string
) {
	await find(orgId, webhookId);
	await prisma.$transaction(async (tx) => {
		await tx.webhook.delete({ where: { id: webhookId } });
		await audit(tx, orgId, actorUserId, 'webhook.delete', webhookId);
	});
}

/// "Send test event": a `webhook.test` event goes through the outbox and is
/// attempted at once; answers that attempt.
export async function sendTest(
	actorUserId: string,
	orgId: string | null,
	webhookId: string,
	ip: string | null
) {
	await find(orgId, webhookId);
	// Like the other writes of an org: not while it is suspended (409 WC-SUS).
	if (orgId) await assertWritable(prisma, { orgId });
	const body = JSON.stringify(
		payload({
			id: randomUUID(),
			orgId,
			actorUserId,
			action: 'webhook.test',
			targetType: 'webhook',
			targetId: webhookId,
			ip,
			createdAt: new Date(),
		})
	);
	const row = await prisma.webhookDelivery.create({
		data: { webhookId, body },
	});
	await attempt(row.id, new Date());
	const done = await prisma.webhookDelivery.findUnique({
		where: { id: row.id },
	});
	if (!done) throw notFound();
	return deliveryDto(done);
}

/// Takes the row for `LEASE_MS`, once across workers and processes.
async function claim(deliveryId: string, now: Date) {
	const { count } = await prisma.webhookDelivery.updateMany({
		where: {
			id: deliveryId,
			state: 'pending',
			OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
		},
		data: { lockedUntil: new Date(+now + LEASE_MS) },
	});
	return count === 1;
}

/// One attempt of a claimed delivery: the target is checked again (DNS may
/// have changed), the request goes to the checked address. A 2xx answer
/// counts, anything else (a redirect too) is a failure.
async function attempt(deliveryId: string, now: Date) {
	if (!(await claim(deliveryId, now))) return;
	const d = await prisma.webhookDelivery.findUnique({
		where: { id: deliveryId },
		include: { webhook: true },
	});
	// The webhook was deleted meanwhile.
	if (!d) return;
	let status: number | null = null;
	let error: string | null = null;
	try {
		const target = await checkTarget(d.webhook.url);
		const secret = await symmetricDecrypt({
			key: BETTER_AUTH_SECRET!,
			data: d.webhook.secret,
		}).catch(() => {
			// BETTER_AUTH_SECRET changed: an error class of its own.
			throw Object.assign(new Error('secret'), { code: 'secret' });
		});
		const timestamp = String(Math.floor(Date.now() / 1000));
		status = await post(
			target,
			{
				'x-wirevault-timestamp': timestamp,
				'x-wirevault-signature': sign(secret, timestamp, d.body),
			},
			d.body
		);
		if (status < 200 || status > 299) {
			error = status >= 300 && status < 400 ? 'redirect' : 'status';
		}
	} catch (e) {
		error = errorClass(e);
	}
	const at = new Date();
	const attempts = d.attempts + 1;
	const retry = error ? nextAttempt(d.createdAt, attempts, at) : null;
	// A webhook that is off (now, by a parallel attempt or by hand) gives up
	// the row.
	const off = error ? await failed(d.webhook, at, !retry) : false;
	const next = off ? null : retry;
	// `updateMany`: the webhook may have been deleted meanwhile.
	await prisma.webhookDelivery.updateMany({
		where: { id: deliveryId },
		data: {
			attempts,
			status,
			error,
			lastAt: at,
			lockedUntil: null,
			state: !error ? 'delivered' : next ? 'pending' : 'failed',
			...(next && { nextAt: next }),
		},
	});
	if (!error) {
		await prisma.webhook.updateMany({
			where: { id: d.webhookId, failingSince: { not: null } },
			data: { failingSince: null },
		});
	}
}

/// A failed attempt: starts the failing time (only a success ends it). Once
/// it is three days old and an event has used up its 24 hours of retries,
/// the webhook is switched off (once: one audit event, one mail) and its
/// pending rows are given up; so a dead endpoint is switched off however
/// rare its events, and one failure after a quiet time never is. True once
/// the webhook is off.
async function failed(
	hook: { id: string; orgId: string | null; failingSince: Date | null },
	at: Date,
	exhausted: boolean
) {
	if (!hook.failingSince) {
		await prisma.webhook.updateMany({
			where: { id: hook.id, failingSince: null },
			data: { failingSince: at },
		});
	}
	if (
		!exhausted ||
		!hook.failingSince ||
		+at - +hook.failingSince < DISABLE_MS
	) {
		const now = await prisma.webhook.findUnique({
			where: { id: hook.id },
			select: { enabled: true },
		});
		return now?.enabled === false;
	}
	const switched = await prisma.$transaction(async (tx) => {
		const { count } = await tx.webhook.updateMany({
			where: { id: hook.id, enabled: true },
			data: { enabled: false },
		});
		if (!count) return false;
		await giveUp(tx, hook.id);
		await record(tx, {
			orgId: hook.orgId,
			actorUserId: null,
			action: 'webhook.disable',
			targetType: 'webhook',
			targetId: hook.id,
		});
		return true;
	});
	if (switched) await mailAdmins(hook.id, hook.orgId);
	return true;
}

/// Logs a non-identifying error code only: a mail error can carry the
/// recipient's address.
const mailFailed = (error: unknown) => {
	const code = (error as { code?: unknown } | null)?.code;
	app.log.error(
		{
			kind: 'webhook-disabled',
			code: typeof code === 'string' ? code : 'unknown',
		},
		'Webhook mail not sent'
	);
};

/// To the organisation's owners and admins, or the instance admins. Shows
/// the host of the URL only (a path may carry a token).
async function mailAdmins(webhookId: string, orgId: string | null) {
	if (!SMTP_HOST) return;
	try {
		const hook = await prisma.webhook.findUniqueOrThrow({
			where: { id: webhookId },
			include: { org: { select: { name: true } } },
		});
		const users = orgId
			? (
					await prisma.member.findMany({
						where: {
							organizationId: orgId,
							role: { in: ['owner', 'admin'] },
							dormantAt: null,
						},
						select: { user: true },
					})
				).map((m) => m.user)
			: await prisma.user.findMany({ where: { instanceRole: 'admin' } });
		const base = (PUBLIC_URL ?? '').replace(/\/+$/, '');
		const data = {
			host: new URL(hook.url).host,
			organisation: hook.org?.name ?? '',
			link: base && `${base}${orgId ? `/orgs/${orgId}` : '/admin'}`,
		};
		for (const user of users) {
			if (user.serviceOrgId) continue;
			await sendTemplatedMail(
				'webhook-disabled',
				user.email,
				toLocale(user.locale) ?? 'en',
				data
			).catch(mailFailed);
		}
	} catch (error) {
		mailFailed(error);
	}
}

/// The worker: attempts due deliveries of enabled webhooks, `BATCH` at a
/// time side by side (each at most `TIMEOUT_MS`), so that one hanging
/// endpoint holds up a round for seconds, never the requests that recorded
/// events. A full batch is followed at once by the next while rows wait
/// (every attempt ends with its row delivered, failed or due later than
/// `now`, so this ends). Returns the number attempted.
export async function deliverDue(now = new Date()) {
	let total = 0;
	for (;;) {
		const n = await deliverBatch(now);
		total += n;
		if (n < BATCH) return total;
	}
}

async function deliverBatch(now: Date) {
	const due = await prisma.webhookDelivery.findMany({
		where: {
			state: 'pending',
			nextAt: { lte: now },
			OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
			webhook: { enabled: true },
		},
		orderBy: { nextAt: 'asc' },
		take: BATCH,
		select: { id: true },
	});
	await Promise.all(due.map((d) => attempt(d.id, now)));
	return due.length;
}

/// Finished deliveries are kept for a week (the list shows the last 20).
export const pruneDeliveries = (now = new Date()) =>
	prisma.webhookDelivery.deleteMany({
		where: {
			state: { not: 'pending' },
			createdAt: { lt: new Date(+now - KEEP_MS) },
		},
	});
