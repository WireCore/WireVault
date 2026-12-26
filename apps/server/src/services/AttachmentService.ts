import type { Readable } from 'node:stream';
import prisma from 'database';
import app from 'index';
import { BlobNotFoundError, getBlobStore } from 'lib/storage';
import { authRequest, record } from 'services/AuditService';
import {
	load,
	notFound as itemNotFound,
	recheckItem,
	type ItemAccess,
} from './ItemService';
import {
	chargeStorage,
	getStorageUsage,
	releaseStorage,
	type StorageOwner,
} from './StorageService';
import { assertDataWriter, assertNotDataVault } from './VaultService';
import { assertWritable, scopeOf } from './WireCloudPlanService';
import { attachmentDto } from 'utils/dto';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { prismaCode } from 'utils/prismaCode';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

export const ATTACHMENTS_PER_ITEM = 100;
/// The orphan sweep leaves younger blobs and records alone: an upload in
/// flight has its blob before its record.
export const SWEEP_AGE_MS = 3_600_000;

const MiB = 1024 * 1024;
/// Nonce and tag of each sealed 1 MiB block (core block format).
const BLOCK_OVERHEAD = 40;

/// The stored size of a file of `plain` bytes: one block at least.
export const sealedSize = (plain: number) =>
	plain + BLOCK_OVERHEAD * Math.max(1, Math.ceil(plain / MiB));

const notFound = () => new HttpError(404, ErrorCodes.ATTACHMENT_NOT_FOUND);
const exists = () => new HttpError(409, ErrorCodes.ATTACHMENT_EXISTS);

/// Who the attachments of a vault's items count against.
export const ownerOf = (vault: {
	ownerUserId: string | null;
	ownerOrgId: string | null;
}): StorageOwner =>
	vault.ownerOrgId
		? { type: 'org', id: vault.ownerOrgId }
		: { type: 'user', id: vault.ownerUserId! };

/// Once more on a deadlock or write conflict (the `chargeStorage` contract),
/// also one in a raw statement (`prismaCode`).
export async function retried<T>(run: () => Promise<T>) {
	try {
		return await run();
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			prismaCode(error) === 'P2034'
		) {
			return run();
		}
		throw error;
	}
}

/// New metadata goes under the item's current key, and only on an item
/// already moved to the vault's key version (as `PUT /items/:id`): 409 RO-VER.
function assertVersions(
	item: { itemKeyVersion: number; vaultKeyVersion: number },
	access: ItemAccess,
	itemKeyVersion: number
) {
	if (
		item.vaultKeyVersion !== access.vault.keyVersion ||
		item.itemKeyVersion !== itemKeyVersion
	) {
		throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
	}
}

/// The write checks of an item change under the org lock (as `change` in
/// `ItemService`); a `write` item grant counts like a vault grant.
async function writable(
	tx: Tx,
	userId: string,
	itemId: string,
	access: ItemAccess
) {
	const fresh = await recheckItem(tx, userId, itemId, access, 'write');
	assertNotDataVault(fresh.vault);
	await assertDataWriter(userId, fresh, tx);
	await assertWritable(tx, scopeOf(fresh.vault));
	return fresh;
}

/// Stores the body as attachment `id` of the item (`write`). `length` is the
/// checked `Content-Length` (`assertUploadLength`), `quota` the owner's.
/// The blob is stored first, then the record and the charge commit together;
/// if they do not, the blob goes.
export async function upload(
	userId: string,
	itemId: string,
	id: string,
	input: {
		meta: string;
		itemKeyVersion: number;
		length: number;
		body: Readable;
		quota: number;
	}
) {
	const { item, access } = await load(userId, itemId, 'write');
	assertNotDataVault(access.vault);
	// A retry of an upload that went through (its answer was lost).
	const done = await prisma.attachment.findUnique({ where: { id } });
	if (done) return repeated(done, itemId, input);
	assertVersions(item, access, input.itemKeyVersion);
	// The cheap refusals before the body is read; the transaction below
	// checks them again and decides.
	await assertDataWriter(userId, access);
	await assertWritable(prisma, scopeOf(access.vault));
	if (
		(await prisma.attachment.count({ where: { itemId } })) >=
		ATTACHMENTS_PER_ITEM
	) {
		throw new HttpError(409, ErrorCodes.ATTACHMENT_LIMIT);
	}
	const owner = ownerOf(access.vault);
	if (
		(await getStorageUsage('attachment', owner)) + input.length >
		input.quota
	) {
		throw new HttpError(409, ErrorCodes.SEND_QUOTA);
	}
	const store = getBlobStore();
	const blob = await store.put(input.body, input.length);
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
				const fresh = await writable(tx, userId, itemId, access);
				// The item row lock orders this against a purge, a rotation
				// and the other uploads of the item.
				const [locked] = await tx.$queryRaw<
					{
						vaultId: string;
						itemKeyVersion: number;
						vaultKeyVersion: number;
						purgedAt: Date | null;
					}[]
				>`SELECT vaultId, itemKeyVersion, vaultKeyVersion, purgedAt FROM Item WHERE id = ${itemId} FOR UPDATE`;
				if (
					!locked ||
					locked.purgedAt ||
					locked.vaultId !== fresh.vault.id
				) {
					throw itemNotFound();
				}
				assertVersions(locked, fresh, input.itemKeyVersion);
				if (
					(await tx.attachment.count({ where: { itemId } })) >=
					ATTACHMENTS_PER_ITEM
				) {
					throw new HttpError(409, ErrorCodes.ATTACHMENT_LIMIT);
				}
				const created = await tx.attachment.create({
					data: {
						id,
						itemId,
						blobId: blob.id,
						size: blob.size,
						meta: input.meta,
						itemKeyVersion: input.itemKeyVersion,
					},
				});
				await record(tx, {
					orgId: fresh.orgId,
					actorUserId: userId,
					action: 'item.attachment.create',
					targetType: 'item',
					targetId: itemId,
					data: { itemId, attachmentId: id, size: blob.size },
					request,
				});
				// Last: it holds the owner's usage row until commit.
				await chargeStorage(
					tx,
					'attachment',
					ownerOf(fresh.vault),
					blob.size,
					input.quota
				);
				return { created: true, attachment: attachmentDto(created) };
			})
		);
	} catch (error) {
		// Only logged: a failing delete must not hide why the upload failed.
		await deleteBlobs([blob.id]);
		// A parallel upload of the same id won.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			const winner = await prisma.attachment.findUnique({
				where: { id },
			});
			if (winner) return repeated(winner, itemId, input);
			throw exists();
		}
		throw error;
	}
}

/// An upload of an existing id: the same one again (same item, size and
/// meta) is answered with the stored record, nothing charged twice; anything
/// else is 409 AT-EX (no replace).
function repeated(
	stored: Parameters<typeof attachmentDto>[0] & { itemId: string },
	itemId: string,
	input: { meta: string; itemKeyVersion: number; length: number }
) {
	if (
		stored.itemId !== itemId ||
		stored.size !== input.length ||
		stored.meta !== input.meta ||
		stored.itemKeyVersion !== input.itemKeyVersion
	) {
		throw exists();
	}
	return { created: false, attachment: attachmentDto(stored) };
}

/// The stored file of attachment `id` (`read` on the item): an item the
/// caller cannot read is 404 IT-NF like the item routes, a missing
/// attachment 404 AT-NF.
export async function download(userId: string, itemId: string, id: string) {
	await load(userId, itemId, 'read');
	const attachment = await prisma.attachment.findFirst({
		where: { id, itemId },
	});
	if (!attachment) throw notFound();
	try {
		const stream = await getBlobStore().get(attachment.blobId);
		return { size: attachment.size, stream };
	} catch (error) {
		if (error instanceof BlobNotFoundError) throw notFound();
		throw error;
	}
}

/// Deletes attachment `id` (`write` on the item): record and quota in one
/// transaction, the file after the commit.
export async function remove(userId: string, itemId: string, id: string) {
	const { access } = await load(userId, itemId, 'write');
	const request = authRequest.getStore();
	const blobIds = await retried(() =>
		prisma.$transaction(async (tx) => {
			const fresh = await writable(tx, userId, itemId, access);
			const where = Prisma.sql`id = ${id} AND itemId = ${itemId}`;
			const [row] = await tx.$queryRaw<
				{ size: number }[]
			>`SELECT size FROM Attachment WHERE ${where} FOR UPDATE`;
			if (!row) throw notFound();
			await record(tx, {
				orgId: fresh.orgId,
				actorUserId: userId,
				action: 'item.attachment.delete',
				targetType: 'item',
				targetId: itemId,
				data: { itemId, attachmentId: id, size: row.size },
				request,
			});
			return dropAttachments(tx, where, ownerOf(fresh.vault));
		})
	);
	await deleteBlobs(blobIds);
}

/// Deletes the attachment records matching `where` (SQL on `Attachment`)
/// and takes their bytes off `owner`'s usage; returns their blob ids, which
/// the caller deletes with `deleteBlobs` after the commit. Every path that
/// deletes items or their attachments goes through here (a foreign key
/// cascade would leave the files and the usage behind). The caller holds the
/// item rows (or the vault row) locked, so no upload slips in between.
export async function dropAttachments(
	tx: Tx,
	where: Prisma.Sql,
	owner: StorageOwner
): Promise<string[]> {
	// A locking read: the latest committed rows, not the snapshot.
	const rows = await tx.$queryRaw<
		{ id: string; blobId: string; size: number }[]
	>`SELECT id, blobId, size FROM Attachment WHERE ${where} FOR UPDATE`;
	if (rows.length === 0) return [];
	await tx.attachment.deleteMany({
		where: { id: { in: rows.map((r) => r.id) } },
	});
	await releaseStorage(
		tx,
		'attachment',
		owner,
		rows.reduce((sum, r) => sum + r.size, 0)
	);
	return rows.map((r) => r.blobId);
}

/// The attachments of every item of the vault (`dropAttachments`), after
/// locking those items: an upload holds its item's row until it commits.
export async function dropVaultAttachments(
	tx: Tx,
	vault: { id: string; ownerUserId: string | null; ownerOrgId: string | null }
) {
	await tx.$queryRaw`SELECT id FROM Item WHERE vaultId = ${vault.id} FOR UPDATE`;
	return dropAttachments(
		tx,
		Prisma.sql`itemId IN (SELECT id FROM Item WHERE vaultId = ${vault.id})`,
		ownerOf(vault)
	);
}

/// Deletes the files of dropped attachments after the commit. A failure is
/// only logged: the orphan sweep removes what is left.
export async function deleteBlobs(blobIds: string[]) {
	if (blobIds.length === 0) return;
	const store = getBlobStore();
	for (const id of blobIds) {
		await store.delete(id).catch((error: unknown) => {
			app.log.warn({ err: error, blobId: id }, 'blob delete failed');
		});
	}
}

/// Moves the usage of an item's attachments from one owner to another
/// (an item moves between a private and an org vault, or between orgs). Call
/// it in the move's transaction with the item row locked; `409 SN-QUOTA` if
/// the new owner's quota does not hold them. Retry the transaction once on
/// P2034 (the `chargeStorage` contract).
export async function moveAttachmentUsage(
	tx: Tx,
	itemId: string,
	from: StorageOwner,
	to: StorageOwner,
	quota: number
) {
	if (from.type === to.type && from.id === to.id) return;
	const rows = await tx.$queryRaw<
		{ size: number }[]
	>`SELECT size FROM Attachment WHERE itemId = ${itemId} FOR UPDATE`;
	const bytes = rows.reduce((sum, r) => sum + r.size, 0);
	if (bytes === 0) return;
	// Both usage rows in a fixed order, so that two opposite moves do not
	// deadlock.
	const steps = [
		[from, () => releaseStorage(tx, 'attachment', from, bytes)],
		[to, () => chargeStorage(tx, 'attachment', to, bytes, quota)],
	] as const;
	const key = (o: StorageOwner) => `${o.type}:${o.id}`;
	for (const [, run] of [...steps].sort((a, b) =>
		key(a[0]) < key(b[0]) ? -1 : 1
	)) {
		await run();
	}
}

const ownerSql = (owner: StorageOwner) =>
	owner.type === 'org'
		? Prisma.sql`v.ownerOrgId = ${owner.id}`
		: Prisma.sql`v.ownerUserId = ${owner.id}`;

/// Sets the owner's attachment usage to the sum of the sizes of their
/// attachment records. The usage row is locked before the sum is read, so an
/// upload or delete running meanwhile is counted exactly once.
export async function recountStorage(owner: StorageOwner) {
	await prisma.$transaction(async (tx) => {
		await tx.$executeRaw`INSERT INTO \`StorageUsage\` (\`kind\`, \`ownerType\`, \`ownerId\`, \`bytes\`, \`updatedAt\`) VALUES ('attachment', ${owner.type}, ${owner.id}, 0, NOW(3)) ON DUPLICATE KEY UPDATE \`bytes\` = \`bytes\``;
		const [{ bytes }] = await tx.$queryRaw<{ bytes: bigint }[]>`
			SELECT CAST(COALESCE(SUM(a.size), 0) AS SIGNED) AS bytes
			FROM Attachment a JOIN Item i ON i.id = a.itemId
			JOIN Vault v ON v.id = i.vaultId WHERE ${ownerSql(owner)}`;
		await tx.storageUsage.update({
			where: {
				kind_ownerType_ownerId: {
					kind: 'attachment',
					ownerType: owner.type,
					ownerId: owner.id,
				},
			},
			data: { bytes: BigInt(bytes) },
		});
	});
}

/// The blob ids of `ids` that a record names, with whether that record is
/// an attachment older than `before` (the missing-file count is for
/// attachments). Send and submission blobs live in the same store: they are
/// named too, or the sweep would delete them.
async function namedBlobIds(ids: string[], before: Date) {
	const where = { blobId: { in: ids } };
	const select = { blobId: true, createdAt: true };
	const [attachments, sends, submissions] = await Promise.all([
		prisma.attachment.findMany({ where, select }),
		prisma.send.findMany({ where, select }),
		prisma.sendSubmission.findMany({ where, select }),
	]);
	return new Map([
		...sends.map((r) => [r.blobId, false] as const),
		...submissions.map((r) => [r.blobId, false] as const),
		...attachments.map((r) => [r.blobId, r.createdAt < before] as const),
	]);
}

const SWEEP_CHUNK = 1000;
/// Where the last sweep's result is kept for the admin
/// (`GET /api/v1/admin/storage/sweep`).
export const SWEEP_SETTING = 'attachment-sweep';

/// The orphan sweep, at start and once a day: deletes the files older than
/// `SWEEP_AGE_MS` that no record names (younger ones may belong to an upload
/// in flight), then recounts every owner's usage. Records whose file is
/// missing are never deleted, only counted (log and admin route): a
/// misconfigured or partly restored store must not cost the records. The
/// listing is checked in chunks, so memory does not grow with the store.
export async function sweepAttachments(now = new Date()) {
	const before = new Date(now.getTime() - SWEEP_AGE_MS);
	const store = getBlobStore();
	let named = 0;
	let chunk: string[] = [];
	const check = async () => {
		const known = await namedBlobIds(chunk, before);
		for (const id of chunk) {
			if (!known.has(id)) await store.delete(id);
			else if (known.get(id)) named += 1;
		}
		chunk = [];
	};
	for await (const id of store.list(before)) {
		chunk.push(id);
		if (chunk.length === SWEEP_CHUNK) await check();
	}
	await check();
	// An old record's file was written before the record, so it was listed.
	const missingFiles =
		(await prisma.attachment.count({
			where: { createdAt: { lt: before } },
		})) - named;
	if (missingFiles > 0) {
		app.log.warn(
			{ records: missingFiles },
			'attachment records without a file'
		);
	}
	const value = JSON.stringify({ at: now.toISOString(), missingFiles });
	await prisma.instanceSetting.upsert({
		where: { key: SWEEP_SETTING },
		create: { key: SWEEP_SETTING, value },
		update: { value },
	});
	const usage = await prisma.storageUsage.findMany({
		where: { kind: 'attachment' },
	});
	const owners = await prisma.$queryRaw<
		{ ownerUserId: string | null; ownerOrgId: string | null }[]
	>`SELECT DISTINCT v.ownerUserId, v.ownerOrgId FROM Attachment a
		JOIN Item i ON i.id = a.itemId JOIN Vault v ON v.id = i.vaultId`;
	const all = new Map<string, StorageOwner>([
		...usage.map(
			(u) =>
				[
					`${u.ownerType}:${u.ownerId}`,
					{
						type: u.ownerType as StorageOwner['type'],
						id: u.ownerId,
					},
				] as const
		),
		...owners.map((v) => {
			const owner = ownerOf(v);
			return [`${owner.type}:${owner.id}`, owner] as const;
		}),
	]);
	for (const owner of all.values()) await recountStorage(owner);
}
