import type { Readable } from 'node:stream';
import prisma from 'database';
import app from 'index';
import { BlobNotFoundError, getBlobStore } from 'lib/storage';
import { authRequest, record } from 'services/AuditService';
import { asItemNotFound, load, notFound as itemNotFound } from './ItemService';
import {
	chargeStorage,
	getStorageUsage,
	releaseStorage,
	type StorageOwner,
} from './StorageService';
import { assertDataWriter, recheckLocked, type Access } from './VaultService';
import { assertWritable, scopeOf } from './WireCloudPlanService';
import { attachmentDto } from 'utils/dto';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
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

/// Once more on a deadlock or write conflict (the `chargeStorage` contract).
async function retried<T>(run: () => Promise<T>) {
	try {
		return await run();
	} catch (error) {
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2034'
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
	access: Access,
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
/// `ItemService`).
async function writable(tx: Tx, userId: string, access: Access) {
	const fresh = await asItemNotFound(() =>
		recheckLocked(tx, userId, access, 'write')
	);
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
	assertVersions(item, access, input.itemKeyVersion);
	if (await prisma.attachment.findUnique({ where: { id } })) throw exists();
	// Early, so that a client does not upload a file only to be refused; the
	// charge below decides.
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
				const fresh = await writable(tx, userId, access);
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
				return attachmentDto(created);
			})
		);
	} catch (error) {
		await store.delete(blob.id);
		// A parallel upload of the same id won.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			throw exists();
		}
		throw error;
	}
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
			const fresh = await writable(tx, userId, access);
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

/// The orphan sweep, at start and once a day: deletes blobs older than
/// `SWEEP_AGE_MS` that no record names, and records older than that whose
/// blob is gone (with their usage), then recounts every owner's usage.
/// Younger ones may belong to an upload in flight.
///
/// shortcut: the old blob ids are held in memory (about 100 bytes each);
/// page through the store if one ever holds millions of files.
export async function sweepAttachments(now = new Date()) {
	const before = new Date(now.getTime() - SWEEP_AGE_MS);
	const store = getBlobStore();
	const stored = new Set<string>();
	for await (const id of store.list(before)) stored.add(id);
	// Send blobs (task 5) live in the same store and must be added here.
	const named = new Set(
		(await prisma.attachment.findMany({ select: { blobId: true } })).map(
			(a) => a.blobId
		)
	);
	for (const id of stored) {
		if (!named.has(id)) await store.delete(id);
	}
	const lost = (
		await prisma.attachment.findMany({
			where: { createdAt: { lt: before } },
			select: { id: true, blobId: true },
		})
	).filter((a) => !stored.has(a.blobId));
	// A store that lists nothing while old records exist is more likely
	// misconfigured (a wrong STORAGE_PATH or bucket) than empty.
	if (stored.size === 0 && lost.length > 0) {
		app.log.warn(
			{ records: lost.length },
			'attachment sweep: the file store lists no files, records kept'
		);
	} else if (lost.length > 0) {
		await prisma.attachment.deleteMany({
			where: { id: { in: lost.map((a) => a.id) } },
		});
		app.log.warn(
			{ records: lost.length },
			'attachment sweep: deleted records without a file'
		);
	}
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
