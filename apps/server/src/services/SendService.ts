import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Readable } from 'node:stream';
import prisma from 'database';
import { BlobNotFoundError, getBlobStore } from 'lib/storage';
import { authRequest, record } from 'services/AuditService';
import { deleteBlobs, retried } from './AttachmentService';
import {
	chargeStorage,
	getStorageUsage,
	releaseStorage,
	type StorageOwner,
} from './StorageService';
import { assertWritable } from './WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

const DAY_MS = 86_400_000;
/// The longest a Send or a request lives.
export const SEND_MAX_DAYS = 30;
/// Slack for the client's clock on the 30 days.
const CLOCK_SLACK_MS = 300_000;
/// How long a download token from `open` can start the download.
export const TOKEN_TTL_MS = 120_000;
/// A download that started but never ended (a crash) holds its Send back
/// this long at most.
const STREAM_MAX_MS = 3_600_000;

/// Every unavailable case: unknown, expired, used up, deleted, wrong proof.
export const gone = () => new HttpError(404, ErrorCodes.SEND_GONE);
const exists = () => new HttpError(409, ErrorCodes.SEND_EXISTS);

// Prisma wants a Uint8Array on its own ArrayBuffer, not a pooled Buffer.
export const sha256 = (data: Uint8Array) =>
	new Uint8Array(createHash('sha256').update(data).digest());

export const userOwner = (id: string): StorageOwner => ({ type: 'user', id });

/// 400 V-IP unless `expiresAt` lies in the future and at most 30 days ahead.
export function assertExpiry(expiresAt: Date, now = Date.now()) {
	const at = expiresAt.getTime();
	if (
		!Number.isFinite(at) ||
		at <= now ||
		at > now + SEND_MAX_DAYS * DAY_MS + CLOCK_SLACK_MS
	) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			`expiresAt must be in the next ${SEND_MAX_DAYS} days`
		);
	}
}

type SendRow = Prisma.SendGetPayload<object>;

const sendDto = (s: SendRow) => ({
	id: s.id,
	kind: s.kind,
	size: s.size,
	meta: s.meta,
	ownerMeta: s.ownerMeta,
	password: s.proofHash !== null,
	expiresAt: s.expiresAt,
	maxViews: s.maxViews,
	views: s.views,
	hideSender: s.hideSender,
	createdAt: s.createdAt,
});

export type SendInput = {
	kind: 'text' | 'file';
	meta: string;
	ownerMeta: string | null;
	expiresAt: Date;
	maxViews: number | null;
	hideSender: boolean;
	password: {
		kdfSalt: Uint8Array<ArrayBuffer>;
		kdfParams: { m: number; t: number; p: number };
		proof: Uint8Array;
	} | null;
	length: number;
	body: Readable;
	quota: number;
};

/// Stores the body as Send `id` of the account. As an attachment upload:
/// the blob first, then the record and the charge against the account's
/// send quota in one transaction; if that does not commit, the blob goes.
export async function create(userId: string, id: string, input: SendInput) {
	// A retry of an upload that went through (its answer was lost).
	const done = await prisma.send.findUnique({ where: { id } });
	if (done) return repeated(done, userId, input);
	assertExpiry(input.expiresAt);
	const owner = userOwner(userId);
	if ((await getStorageUsage('send', owner)) + input.length > input.quota) {
		throw new HttpError(409, ErrorCodes.SEND_QUOTA);
	}
	// The cheap refusal before the body is stored; the transaction below
	// checks it again and decides.
	await assertWritable(prisma, { userId });
	const blob = await getBlobStore().put(input.body, input.length);
	try {
		if (blob.size !== input.length) {
			throw new HttpError(
				400,
				ErrorCodes.INVALID_PAYLOAD,
				'body shorter than Content-Length'
			);
		}
		const request = authRequest.getStore();
		return await retried(() =>
			prisma.$transaction(async (tx) => {
				// A Send uses the account's storage: not while WireCloud
				// suspended the private area (409 WC-SUS).
				await assertWritable(tx, { userId });
				const created = await tx.send.create({
					data: {
						id,
						ownerId: userId,
						kind: input.kind,
						blobId: blob.id,
						size: blob.size,
						meta: input.meta,
						ownerMeta: input.ownerMeta,
						kdfSalt: input.password?.kdfSalt,
						kdfParams: input.password?.kdfParams,
						proofHash:
							input.password && sha256(input.password.proof),
						expiresAt: input.expiresAt,
						maxViews: input.maxViews,
						hideSender: input.hideSender,
					},
				});
				await record(tx, {
					orgId: null,
					actorUserId: userId,
					action: 'send.create',
					targetType: 'send',
					targetId: id,
					data: { kind: input.kind, size: blob.size },
					request,
				});
				// Last: it holds the usage row until commit.
				await chargeStorage(tx, 'send', owner, blob.size, input.quota);
				return { created: true, send: sendDto(created) };
			})
		);
	} catch (error) {
		await deleteBlobs([blob.id]);
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			const winner = await prisma.send.findUnique({ where: { id } });
			if (winner) return repeated(winner, userId, input);
			throw exists();
		}
		throw error;
	}
}

/// An upload of an existing id: the same one again is answered with the
/// stored record, anything else is 409 SN-EX.
function repeated(stored: SendRow, userId: string, input: SendInput) {
	if (
		stored.ownerId !== userId ||
		stored.kind !== input.kind ||
		stored.size !== input.length ||
		stored.meta !== input.meta ||
		stored.expiresAt.getTime() !== input.expiresAt.getTime()
	) {
		throw exists();
	}
	return { created: false, send: sendDto(stored) };
}

/// The account's Sends, newest first (used up or expired ones until the
/// server deletes them).
export async function list(userId: string) {
	const sends = await prisma.send.findMany({
		where: { ownerId: userId },
		orderBy: { createdAt: 'desc' },
	});
	return sends.map(sendDto);
}

/// Deletes the rows of `ids` with their tokens and takes their bytes off
/// their owners' usage; returns the blob ids for `deleteBlobs` after the
/// commit. The caller holds the Send rows locked.
async function dropSends(
	tx: Tx,
	rows: { id: string; ownerId: string; blobId: string; size: number }[]
) {
	if (rows.length === 0) return [];
	const ids = rows.map((r) => r.id);
	await tx.sendToken.deleteMany({ where: { sendId: { in: ids } } });
	await tx.send.deleteMany({ where: { id: { in: ids } } });
	const bytes = new Map<string, number>();
	for (const r of rows) {
		bytes.set(r.ownerId, (bytes.get(r.ownerId) ?? 0) + r.size);
	}
	for (const [ownerId, size] of bytes) {
		await releaseStorage(tx, 'send', userOwner(ownerId), size);
	}
	return rows.map((r) => r.blobId);
}

const lockSend = (tx: Tx, where: Prisma.Sql) =>
	tx.$queryRaw<
		{ id: string; ownerId: string; blobId: string; size: number }[]
	>`SELECT id, ownerId, blobId, size FROM Send WHERE ${where} FOR UPDATE`;

/// Deletes one of the account's Sends (404 SN-GONE if there is none).
export async function remove(userId: string, id: string) {
	const request = authRequest.getStore();
	const blobIds = await retried(() =>
		prisma.$transaction(async (tx) => {
			const rows = await lockSend(
				tx,
				Prisma.sql`id = ${id} AND ownerId = ${userId}`
			);
			if (rows.length === 0) throw gone();
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'send.delete',
				targetType: 'send',
				targetId: id,
				data: { size: rows[0].size },
				request,
			});
			return dropSends(tx, rows);
		})
	);
	await deleteBlobs(blobIds);
}

const available = (send: SendRow | null, now: Date): send is SendRow =>
	send !== null &&
	send.expiresAt > now &&
	(send.maxViews === null || send.views < send.maxViews);

/// `GET /public/send/:id/info`: what the page needs before `open`. Counts
/// no view.
export async function info(id: string) {
	const send = await prisma.send.findUnique({ where: { id } });
	if (!available(send, new Date())) throw gone();
	return {
		kind: send.kind,
		size: send.size,
		password: send.proofHash !== null,
		kdfSalt: send.kdfSalt && toBase64(send.kdfSalt),
		kdfParams: send.kdfParams,
		expiresAt: send.expiresAt,
	};
}

/// `POST /public/send/:id/open`: checks the proof of a password Send (a
/// wrong or missing one counts no view), then counts the view in one
/// conditional statement, so concurrent opens never pass `maxViews`, and
/// hands out a one-time download token.
export async function open(id: string, proof: string | undefined) {
	const now = new Date();
	const send = await prisma.send.findUnique({
		where: { id },
		include: { owner: { select: { email: true } } },
	});
	if (!available(send, now)) throw gone();
	if (send.proofHash) {
		// Hashing first makes the comparison constant-time and the length
		// fixed; a malformed proof is just a wrong one.
		const given = sha256(Buffer.from(proof ?? '', 'base64'));
		if (!timingSafeEqual(given, send.proofHash)) throw gone();
	}
	const token = randomBytes(32);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const { count } = await tx.send.updateMany({
			where: {
				id,
				expiresAt: { gt: now },
				OR: [
					{ maxViews: null },
					{ views: { lt: prisma.send.fields.maxViews } },
				],
			},
			data: { views: { increment: 1 } },
		});
		if (count !== 1) throw gone();
		await tx.sendToken.create({
			data: {
				hash: sha256(token),
				sendId: id,
				expiresAt: new Date(now.getTime() + TOKEN_TTL_MS),
			},
		});
		await record(tx, {
			orgId: null,
			actorUserId: null,
			action: 'send.open',
			targetType: 'send',
			targetId: id,
			request,
		});
	});
	return {
		kind: send.kind,
		size: send.size,
		meta: send.meta,
		sender: send.hideSender ? null : send.owner.email,
		token: token.toString('base64url'),
	};
}

/// `GET /public/send/:id/content`: takes the token (once, before it
/// expires, only for this Send) and returns the stream. `done` must run
/// when the response ends: it frees the token and deletes a Send that is
/// used up or expired.
export async function content(id: string, token: string) {
	const now = new Date();
	const hash = sha256(Buffer.from(token, 'base64url'));
	const { count } = await prisma.sendToken.updateMany({
		where: { hash, sendId: id, usedAt: null, expiresAt: { gt: now } },
		data: { usedAt: now },
	});
	if (count !== 1) throw gone();
	const done = () => finish(id, hash);
	try {
		const send = await prisma.send.findUnique({ where: { id } });
		if (!send) throw gone();
		const stream = await getBlobStore().get(send.blobId);
		return { size: send.size, stream, done };
	} catch (error) {
		await done();
		if (error instanceof BlobNotFoundError) throw gone();
		throw error;
	}
}

async function finish(id: string, hash: Uint8Array<ArrayBuffer>) {
	await prisma.sendToken.deleteMany({ where: { hash } });
	await settle(id, new Date());
}

/// Tokens that still hold their Send back: unused and valid, or used by a
/// download that may still run.
const holding = (now: Date): Prisma.SendTokenWhereInput => ({
	OR: [
		{ usedAt: null, expiresAt: { gt: now } },
		{ usedAt: { gt: new Date(now.getTime() - STREAM_MAX_MS) } },
	],
});

/// Deletes Send `id` (record, blob, quota) if it is used up or expired and
/// no token holds it any more.
async function settle(id: string, now: Date) {
	const blobIds = await retried(() =>
		prisma.$transaction(async (tx) => {
			const rows = await lockSend(tx, Prisma.sql`id = ${id}`);
			const send = rows.length
				? await tx.send.findUnique({ where: { id } })
				: null;
			if (!send || available(send, now)) return [];
			if (
				await tx.sendToken.count({
					where: { sendId: id, ...holding(now) },
				})
			) {
				return [];
			}
			return dropSends(tx, rows);
		})
	);
	await deleteBlobs(blobIds);
}

/// The timer: drops tokens that hold nothing any more, then deletes the
/// Sends that are expired or used up (`settle`), up to 1000 per run.
export async function expireSends(now = new Date()) {
	// Not `NOT holding(now)`: NULL comparisons would keep unused tokens.
	await prisma.sendToken.deleteMany({
		where: {
			OR: [
				{ usedAt: null, expiresAt: { lte: now } },
				{ usedAt: { lte: new Date(now.getTime() - STREAM_MAX_MS) } },
			],
		},
	});
	// The ones a token still holds come once it is gone.
	const held = await prisma.sendToken.findMany({
		select: { sendId: true },
		distinct: ['sendId'],
	});
	const due = await prisma.send.findMany({
		where: {
			OR: [
				{ expiresAt: { lte: now } },
				{ views: { gte: prisma.send.fields.maxViews } },
			],
			id: { notIn: held.map((t) => t.sendId) },
		},
		select: { id: true },
		take: 1000,
	});
	for (const { id } of due) await settle(id, now);
}
