import type { Readable } from 'node:stream';
import prisma from 'database';
import { BlobNotFoundError, getBlobStore } from 'lib/storage';
import { authRequest, record } from 'services/AuditService';
import { deleteBlobs, retried } from './AttachmentService';
import { assertExpiry, gone, userOwner } from './SendService';
import {
	chargeStorage,
	getStorageUsage,
	releaseStorage,
} from './StorageService';
import { assertNotDataVault, requireAccess } from './VaultService';
import { assertWritable, scopeOf } from './WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

const exists = () => new HttpError(409, ErrorCodes.SEND_EXISTS);

/// 403 or 404 VA-NF unless the requester may write the target vault (not a
/// data vault).
async function assertTarget(userId: string, vaultId: string) {
	const access = await requireAccess(userId, vaultId, 'write');
	assertNotDataVault(access.vault);
	return access;
}

/// Creates request `id` of the account into `vaultId` (`write`).
export async function create(
	userId: string,
	input: {
		id: string;
		vaultId: string;
		privateKey: string;
		ownerMeta: string | null;
		publicKeyHash: Uint8Array<ArrayBuffer>;
		expiresAt: Date;
		maxSubmissions: number;
	}
) {
	assertExpiry(input.expiresAt);
	const { vault } = await assertTarget(userId, input.vaultId);
	const request = authRequest.getStore();
	try {
		const created = await prisma.$transaction(async (tx) => {
			// Submissions use the account's storage and become items of the
			// target vault: neither may be suspended (409 WC-SUS).
			await assertWritable(tx, { userId });
			if (vault.ownerOrgId) await assertWritable(tx, scopeOf(vault));
			const row = await tx.sendRequest.create({
				data: { ...input, ownerId: userId },
			});
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'send.request.create',
				targetType: 'send_request',
				targetId: input.id,
				data: {
					vaultId: input.vaultId,
					maxSubmissions: input.maxSubmissions,
				},
				request,
			});
			return row;
		});
		return requestDto({ ...created, _count: { entries: 0 } });
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			throw exists();
		}
		throw error;
	}
}

const requestDto = (
	r: Prisma.SendRequestGetPayload<object> & { _count: { entries: number } }
) => ({
	id: r.id,
	vaultId: r.vaultId,
	privateKey: r.privateKey,
	ownerMeta: r.ownerMeta,
	expiresAt: r.expiresAt,
	maxSubmissions: r.maxSubmissions,
	submissions: r.submissions,
	pending: r._count.entries,
	createdAt: r.createdAt,
});

/// The account's requests, newest first; `pending` counts the submissions
/// not yet acknowledged.
export async function list(userId: string) {
	const rows = await prisma.sendRequest.findMany({
		where: { ownerId: userId },
		include: { _count: { select: { entries: true } } },
		orderBy: { createdAt: 'desc' },
	});
	return rows.map(requestDto);
}

/// Deletes the submissions matching `where` (SQL on `SendSubmission`) and
/// takes their bytes off the requester's usage; the blob ids for
/// `deleteBlobs` after the commit.
async function dropSubmissions(tx: Tx, where: Prisma.Sql, ownerId: string) {
	const rows = await tx.$queryRaw<
		{ id: string; blobId: string; size: number }[]
	>`SELECT id, blobId, size FROM SendSubmission WHERE ${where} FOR UPDATE`;
	if (rows.length === 0) return [];
	await tx.sendSubmission.deleteMany({
		where: { id: { in: rows.map((r) => r.id) } },
	});
	await releaseStorage(
		tx,
		'send',
		userOwner(ownerId),
		rows.reduce((sum, r) => sum + r.size, 0)
	);
	return rows.map((r) => r.blobId);
}

/// Deletes request `id` with its submissions; `ownerId` set: only the
/// owner's (404 SN-GONE otherwise). The timer passes `expiredBy` instead.
async function drop(id: string, by: { ownerId: string } | { expiredBy: Date }) {
	const request = authRequest.getStore();
	const blobIds = await retried(() =>
		prisma.$transaction(async (tx) => {
			const [row] = await tx.$queryRaw<
				{ id: string }[]
			>`SELECT id FROM SendRequest WHERE id = ${id} FOR UPDATE`;
			const fresh = row
				? await tx.sendRequest.findUnique({ where: { id } })
				: null;
			if (
				!fresh ||
				('ownerId' in by
					? fresh.ownerId !== by.ownerId
					: fresh.expiresAt > by.expiredBy)
			) {
				if ('ownerId' in by) throw gone();
				return [];
			}
			const blobs = await dropSubmissions(
				tx,
				Prisma.sql`requestId = ${id}`,
				fresh.ownerId
			);
			await tx.sendRequest.delete({ where: { id } });
			if ('ownerId' in by) {
				await record(tx, {
					orgId: null,
					actorUserId: by.ownerId,
					action: 'send.request.delete',
					targetType: 'send_request',
					targetId: id,
					data: { submissions: blobs.length },
					request,
				});
			}
			return blobs;
		})
	);
	await deleteBlobs(blobIds);
}

export const remove = (userId: string, id: string) =>
	drop(id, { ownerId: userId });

/// The timer: deletes expired requests with the submissions they still
/// hold, up to 1000 per run.
export async function expireRequests(now = new Date()) {
	const due = await prisma.sendRequest.findMany({
		where: { expiresAt: { lte: now } },
		select: { id: true },
		take: 1000,
	});
	for (const { id } of due) await drop(id, { expiredBy: now });
}

/// One of the account's requests, or 404 SN-GONE.
async function own(userId: string, id: string) {
	const request = await prisma.sendRequest.findUnique({ where: { id } });
	if (!request || request.ownerId !== userId) throw gone();
	return request;
}

const submissionDto = (s: Prisma.SendSubmissionGetPayload<object>) => ({
	id: s.id,
	size: s.size,
	key: s.key,
	meta: s.meta,
	createdAt: s.createdAt,
});

/// The submissions of one of the account's requests, oldest first; the
/// requester still needs `write` on the target vault.
export async function listSubmissions(userId: string, id: string) {
	const request = await own(userId, id);
	await assertTarget(userId, request.vaultId);
	const rows = await prisma.sendSubmission.findMany({
		where: { requestId: id },
		orderBy: { createdAt: 'asc' },
	});
	return rows.map(submissionDto);
}

/// The stored stream of a submission; the requester still needs `write` on
/// the target vault.
export async function download(
	userId: string,
	id: string,
	submissionId: string
) {
	const request = await own(userId, id);
	await assertTarget(userId, request.vaultId);
	const submission = await prisma.sendSubmission.findFirst({
		where: { id: submissionId, requestId: id },
	});
	if (!submission) throw gone();
	try {
		const stream = await getBlobStore().get(submission.blobId);
		return { size: submission.size, stream };
	} catch (error) {
		if (error instanceof BlobNotFoundError) throw gone();
		throw error;
	}
}

/// Acknowledges a submission once the client has made the vault item from
/// it: record, quota and file go.
export async function acknowledge(
	userId: string,
	id: string,
	submissionId: string
) {
	await own(userId, id);
	const request = authRequest.getStore();
	const blobIds = await retried(() =>
		prisma.$transaction(async (tx) => {
			const blobs = await dropSubmissions(
				tx,
				Prisma.sql`id = ${submissionId} AND requestId = ${id}`,
				userId
			);
			if (blobs.length === 0) throw gone();
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'send.request.ack',
				targetType: 'send_request',
				targetId: id,
				data: { submissionId },
				request,
			});
			return blobs;
		})
	);
	await deleteBlobs(blobIds);
}

/// A request that takes submissions: there, not expired, not used up, and
/// its owner may still write the target vault. 404 SN-GONE otherwise.
async function open(id: string) {
	return (await openWithVault(id)).request;
}

async function openWithVault(id: string) {
	const request = await prisma.sendRequest.findUnique({ where: { id } });
	if (
		!request ||
		request.expiresAt <= new Date() ||
		request.submissions >= request.maxSubmissions
	) {
		throw gone();
	}
	try {
		const { vault } = await assertTarget(request.ownerId, request.vaultId);
		return { request, vault };
	} catch (error) {
		if (error instanceof HttpError) throw gone();
		throw error;
	}
}

type Vault = Awaited<ReturnType<typeof assertTarget>>['vault'];

/// A submission uses the requester's storage and becomes an item of the
/// target vault: neither may be suspended (409 WC-SUS).
async function assertAccepting(
	tx: Tx | typeof prisma,
	ownerId: string,
	vault: Vault
) {
	await assertWritable(tx, { userId: ownerId });
	if (vault.ownerOrgId) await assertWritable(tx, scopeOf(vault));
}

/// `GET /public/request/:id/info`.
export async function info(id: string, maxFileBytes: number) {
	const request = await open(id);
	return {
		publicKeyHash: toBase64(request.publicKeyHash),
		expiresAt: request.expiresAt,
		remaining: request.maxSubmissions - request.submissions,
		maxFileBytes,
	};
}

/// The request had no free slot (or expired) when the submission was counted.
class SlotTaken extends Error {}

type SubmissionInput = {
	key: string;
	meta: string;
	length: number;
	body: Readable;
	quota: number;
};

/// `PUT /public/request/:id/submissions/:submissionId`: stores the body,
/// then counts the submission in one conditional statement (so
/// `maxSubmissions` holds under concurrency), creates the record and charges
/// the requester's send quota in one transaction; if that does not commit,
/// the blob goes.
export async function submit(
	id: string,
	submissionId: string,
	input: SubmissionInput
) {
	const done = await prisma.sendSubmission.findUnique({
		where: { id: submissionId },
	});
	if (done) return repeated(done, id, input);
	const { request, vault } = await openWithVault(id);
	// The cheap refusal before the body is stored; the transaction below
	// checks it again and decides.
	await assertAccepting(prisma, request.ownerId, vault);
	const owner = userOwner(request.ownerId);
	if ((await getStorageUsage('send', owner)) + input.length > input.quota) {
		throw new HttpError(409, ErrorCodes.SEND_QUOTA);
	}
	const blob = await getBlobStore().put(input.body, input.length);
	try {
		if (blob.size !== input.length) {
			throw new HttpError(
				400,
				ErrorCodes.INVALID_PAYLOAD,
				'body shorter than Content-Length'
			);
		}
		const from = authRequest.getStore();
		return await retried(() =>
			prisma.$transaction(async (tx) => {
				await assertAccepting(tx, request.ownerId, vault);
				const { count } = await tx.sendRequest.updateMany({
					where: {
						id,
						expiresAt: { gt: new Date() },
						submissions: {
							lt: prisma.sendRequest.fields.maxSubmissions,
						},
					},
					data: { submissions: { increment: 1 } },
				});
				if (count !== 1) throw new SlotTaken();
				const created = await tx.sendSubmission.create({
					data: {
						id: submissionId,
						requestId: id,
						blobId: blob.id,
						size: blob.size,
						key: input.key,
						meta: input.meta,
					},
				});
				await record(tx, {
					orgId: null,
					actorUserId: null,
					action: 'send.request.submit',
					targetType: 'send_request',
					targetId: id,
					data: { submissionId, size: blob.size },
					request: from,
				});
				// Last: it holds the usage row until commit.
				await chargeStorage(tx, 'send', owner, blob.size, input.quota);
				return { created: true, submission: submissionDto(created) };
			})
		);
	} catch (error) {
		await deleteBlobs([blob.id]);
		// A parallel upload of the same id won: it inserted first (P2002) or
		// took the last free slot first.
		if (
			error instanceof SlotTaken ||
			(error instanceof Prisma.PrismaClientKnownRequestError &&
				error.code === 'P2002')
		) {
			const winner = await prisma.sendSubmission.findUnique({
				where: { id: submissionId },
			});
			if (winner) return repeated(winner, id, input);
			throw gone();
		}
		throw error;
	}
}

/// The same submission again (a retry after a lost answer) is answered
/// with what was stored; anything else under this id is 404 SN-GONE, like
/// every other public failure.
function repeated(
	stored: Prisma.SendSubmissionGetPayload<object>,
	id: string,
	input: SubmissionInput
) {
	if (
		stored.requestId !== id ||
		stored.size !== input.length ||
		stored.key !== input.key ||
		stored.meta !== input.meta
	) {
		throw gone();
	}
	return { created: false, submission: submissionDto(stored) };
}
