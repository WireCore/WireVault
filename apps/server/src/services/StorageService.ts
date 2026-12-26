// Every lookup by name uses the fixed keys of STORAGE_LIMITS.
/* eslint-disable security/detect-object-injection */
import prisma from 'database';
import type { Prisma } from '../generated/prisma/client';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

type Tx = Prisma.TransactionClient;

const MiB = 1024 * 1024;

/// The instance-wide file limits in bytes, kept in `InstanceSetting` and set
/// by the instance admin: key, default and the highest allowed value. The
/// lowest is 1 MiB for each. The per-file limits count plaintext bytes: an
/// upload route compares the declared ciphertext length against the sealed
/// size of the limit (the core's block format adds a fixed overhead per
/// 1 MiB block), so a file exactly at the limit still fits. The quotas count
/// the stored (ciphertext) bytes. There is no instance-wide total: quota
/// times owners can exceed the disk.
export const STORAGE_LIMITS = {
	sendMaxFileBytes: {
		key: 'send-max-file-bytes',
		default: 25 * MiB,
		max: 100 * MiB,
	},
	sendQuotaPerAccountBytes: {
		key: 'send-quota-per-account-bytes',
		default: 500 * MiB,
		max: 1024 * MiB,
	},
	attachmentMaxFileBytes: {
		key: 'attachment-max-file-bytes',
		default: 25 * MiB,
		max: 100 * MiB,
	},
	// Per account for private vaults, per organisation for org vaults.
	attachmentQuotaPerOwnerBytes: {
		key: 'attachment-quota-per-owner-bytes',
		default: 1024 * MiB,
		max: 1024 * 1024 * MiB,
	},
} as const;
export const MIN_LIMIT_BYTES = MiB;

export type StorageLimits = Record<keyof typeof STORAGE_LIMITS, number>;
const NAMES = Object.keys(STORAGE_LIMITS) as (keyof StorageLimits)[];

/// The current limits; a missing or unusable stored value counts as its
/// default.
export async function getStorageLimits(): Promise<StorageLimits> {
	const rows = await prisma.instanceSetting.findMany({
		where: { key: { in: NAMES.map((name) => STORAGE_LIMITS[name].key) } },
	});
	const stored = new Map(rows.map((row) => [row.key, Number(row.value)]));
	return Object.fromEntries(
		NAMES.map((name) => {
			const { key, default: fallback, max } = STORAGE_LIMITS[name];
			const value = stored.get(key);
			const valid =
				Number.isSafeInteger(value) &&
				value! >= MIN_LIMIT_BYTES &&
				value! <= max;
			return [name, valid ? value! : fallback];
		})
	) as StorageLimits;
}

const LIMITS_CACHE_MS = 60_000;
let cached: { limits: StorageLimits; until: number } | undefined;
// Counts the forgets: a read that began before one must not fill the cache.
let generation = 0;

/// The limits as of at most a minute ago, for the public instance answer
/// that every client asks on start; a change by the admin shows at once in
/// this process, in another one within the minute. Uploads use the exact
/// `getStorageLimits`.
export async function getCachedStorageLimits(): Promise<StorageLimits> {
	if (cached && cached.until > Date.now()) return cached.limits;
	const started = generation;
	const limits = await getStorageLimits();
	if (started === generation) {
		cached = { limits, until: Date.now() + LIMITS_CACHE_MS };
	}
	return limits;
}

export const forgetCachedStorageLimits = () => {
	generation++;
	cached = undefined;
};

/// Stores all four limits; the route has checked the ranges.
export async function setStorageLimits(limits: StorageLimits): Promise<void> {
	forgetCachedStorageLimits();
	await prisma.$transaction(
		NAMES.map((name) => {
			const { key } = STORAGE_LIMITS[name];
			const value = String(limits[name]);
			return prisma.instanceSetting.upsert({
				where: { key },
				create: { key, value },
				update: { value },
			});
		})
	);
	// Again after the commit: a read that began before it must not stay.
	forgetCachedStorageLimits();
}

/// Who a stored file counts against: the account (Send, attachments in
/// private vaults) or the organisation (attachments in org vaults).
export type StorageOwner = { type: 'user' | 'org'; id: string };
export type StorageKind = 'send' | 'attachment';

const usageKey = (kind: StorageKind, owner: StorageOwner) => ({
	kind,
	ownerType: owner.type,
	ownerId: owner.id,
});

/// Adds `bytes` to the owner's usage of `kind`, or throws `409 SN-QUOTA` if
/// that would pass `quota`. The check and the increment run under an
/// exclusive lock on the owner's row, so concurrent uploads cannot pass the
/// quota together.
///
/// Contract for the callers (T3, T5):
/// - Call it in the transaction that creates the record for the stored blob.
///   If that transaction does not commit, for whatever reason (not only
///   `SN-QUOTA`), delete the blob.
/// - Make it the last write of the transaction: it holds the owner's usage
///   row locked until commit, and a fixed lock order (records first, usage
///   last) avoids deadlocks with vault or item rows. Retry the whole
///   transaction once on Prisma `P2034` (deadlock or write conflict, also
///   in a raw statement: `AttachmentService.retried`).
/// - `bytes` is the stored (ciphertext) size, a non-negative integer.
/// - Every record keeps its blob size, so that a later `recountStorage` can
///   rebuild the counter as the sum over the owner's records.
/// - A change of owner (an item with attachments moves between a private and
///   an org vault) is `releaseStorage(old)` plus `chargeStorage(new)` in the
///   same transaction, and can fail with `SN-QUOTA`.
export async function chargeStorage(
	tx: Tx,
	kind: StorageKind,
	owner: StorageOwner,
	bytes: number,
	quota: number
): Promise<void> {
	const key = usageKey(kind, owner);
	// Makes sure the row exists and locks it exclusively. Not INSERT IGNORE:
	// that takes a shared lock on an existing row, and two charges upgrading
	// it for the UPDATE below deadlock.
	await tx.$executeRaw`INSERT INTO \`StorageUsage\` (\`kind\`, \`ownerType\`, \`ownerId\`, \`bytes\`, \`updatedAt\`) VALUES (${kind}, ${owner.type}, ${owner.id}, 0, NOW(3)) ON DUPLICATE KEY UPDATE \`bytes\` = \`bytes\``;
	const { count } = await tx.storageUsage.updateMany({
		where: { ...key, bytes: { lte: BigInt(quota - bytes) } },
		data: { bytes: { increment: BigInt(bytes) } },
	});
	if (count !== 1) throw new HttpError(409, ErrorCodes.SEND_QUOTA);
}

/// Takes `bytes` off the owner's usage, never below zero. Call it wherever
/// the blob is deleted, in the transaction that deletes the record: permanent
/// delete, purge, vault, org and account deletion (cascades included), Send
/// expiry and the deletion after the last allowed access. Each path needs a
/// test that shows the usage back at 0. The rows of a deleted account or org
/// are removed in its deletion path (there is no foreign key).
export async function releaseStorage(
	tx: Tx,
	kind: StorageKind,
	owner: StorageOwner,
	bytes: number
): Promise<void> {
	const key = usageKey(kind, owner);
	const { count } = await tx.storageUsage.updateMany({
		where: { ...key, bytes: { gte: BigInt(bytes) } },
		data: { bytes: { decrement: BigInt(bytes) } },
	});
	if (count === 0) {
		await tx.storageUsage.updateMany({ where: key, data: { bytes: 0n } });
	}
}

/// The owner's current usage of `kind` in bytes.
export async function getStorageUsage(
	kind: StorageKind,
	owner: StorageOwner
): Promise<number> {
	const row = await prisma.storageUsage.findUnique({
		where: { kind_ownerType_ownerId: usageKey(kind, owner) },
	});
	return Number(row?.bytes ?? 0n);
}
