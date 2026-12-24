import prisma from 'database';
import { SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { sendRecoveryMail } from 'lib/mails';
import { authRequest, record } from 'services/AuditService';
import { userGrants } from 'services/ItemGrantService';
import { exposeItems } from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError } from 'utils/http';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

// Same bounds as the core (crates/core/src/crypto/kdf.rs). A second line of
// defence: the client checks them itself.
const KDF_BOUNDS = { m: [19456, 262144], t: [2, 10], p: [1, 8] } as const;

export type Wrap = {
	kdfSalt: string;
	kdfParams: { m: number; t: number; p: number };
	envelope: string;
	label?: string;
};

/// 400 V-IP for Argon2id parameters outside the core's bounds.
export function assertKdfParams(params: Wrap['kdfParams']) {
	for (const [name, [min, max]] of Object.entries(KDF_BOUNDS)) {
		const value = params[name as 'm' | 't' | 'p'];
		if (value < min || value > max) {
			throw new HttpError(
				400,
				ErrorCodes.INVALID_PAYLOAD,
				`kdfParams.${name} must be between ${min} and ${max}`
			);
		}
	}
}

function row(userId: string, keyId: number, type: string, wrap: Wrap) {
	assertKdfParams(wrap.kdfParams);
	return {
		userId,
		keyId,
		type,
		label: type === 'recovery_code' ? (wrap.label ?? null) : null,
		kdfSalt: fromBase64(wrap.kdfSalt, 'kdfSalt', 16),
		kdfParams: wrap.kdfParams,
		envelope: wrap.envelope,
	};
}

const recoveryRows = (userId: string, keyId: number, recovery: Wrap[]) =>
	recovery.map((wrap) => row(userId, keyId, 'recovery_code', wrap));

/// The active key with its active wraps, the pending key (without wraps) and
/// the sealed keys with theirs.
export async function getKeys(userId: string) {
	const key = await prisma.userKeys.findUnique({ where: { userId } });
	if (!key) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	const [wraps, inactive] = await Promise.all([
		prisma.userKeyWrap.findMany({
			// Emergency wraps belong to their contacts, never to these routes.
			where: {
				userId,
				type: { not: 'emergency' },
				state: { in: ['active', 'sealed'] },
			},
			orderBy: { createdAt: 'asc' },
		}),
		prisma.inactiveUserKey.findMany({
			where: { userId },
			orderBy: { keyId: 'asc' },
		}),
	]);
	return {
		key,
		wraps: wraps.filter((w) => w.state === 'active'),
		pending: inactive.find((k) => k.state === 'pending') ?? null,
		sealed: inactive
			.filter((k) => k.state === 'sealed')
			.map((k) => ({
				...k,
				wraps: wraps.filter(
					(w) => w.state === 'sealed' && w.keyId === k.keyId
				),
			})),
	};
}

export async function createKeys(
	userId: string,
	publicKey: string,
	password: Wrap,
	recovery: Wrap[]
) {
	const data = [
		row(userId, 1, 'password', password),
		...recoveryRows(userId, 1, recovery),
	];
	const key = fromBase64(publicKey, 'publicKey', 32);
	try {
		await prisma.$transaction(async (tx) => {
			// The primary key on userId lets exactly one of parallel requests in.
			await tx.userKeys.create({ data: { userId, publicKey: key } });
			await tx.userKeyWrap.createMany({ data });
		});
	} catch (error) {
		if ((error as { code?: string }).code === 'P2002') {
			throw new HttpError(409, ErrorCodes.KEY_EXISTS);
		}
		throw error;
	}
}

/// `provenKeyId`: the key the session proved. A key switch that committed
/// since then must not get wraps of the old key (403 K-PR).
async function replace(
	userId: string,
	provenKeyId: number,
	type: 'password' | 'recovery_code',
	wraps: Wrap[]
) {
	await prisma.$transaction(async (tx) => {
		const key = await lockProvenKey(tx, userId, provenKeyId);
		await replaceWraps(tx, userId, key.keyId, type, wraps);
	});
}

/// The active key `keyId`'s wraps of `type` become `wraps` (pending and
/// sealed wraps stay). Take the key row first.
export async function replaceWraps(
	tx: Tx,
	userId: string,
	keyId: number,
	type: 'password' | 'recovery_code',
	wraps: Wrap[]
) {
	const data = wraps.map((wrap) => row(userId, keyId, type, wrap));
	await tx.userKeyWrap.deleteMany({
		where: { userId, type, keyId, state: { in: ['active', 'used'] } },
	});
	await tx.userKeyWrap.createMany({ data });
}

export const replacePassword = (
	userId: string,
	provenKeyId: number,
	password: Wrap
) => replace(userId, provenKeyId, 'password', [password]);

export const replaceRecovery = (
	userId: string,
	provenKeyId: number,
	recovery: Wrap[]
) => replace(userId, provenKeyId, 'recovery_code', recovery);

export async function markRecoveryUsed(userId: string, id: string) {
	const { count } = await prisma.userKeyWrap.updateMany({
		where: { id, userId, type: 'recovery_code', state: 'active' },
		data: { state: 'used', usedAt: new Date() },
	});
	if (count !== 1) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
}

/// The active key row, locked: a new pending key, its approval and its
/// cancellation wait for each other on it. Take it before the org lock. 404
/// K-NF without keys when `required`.
export async function lockUserKey(tx: Tx, userId: string, required = true) {
	const [key] = await tx.$queryRaw<{ keyId: number }[]>`
		SELECT keyId FROM UserKeys WHERE userId = ${userId} FOR UPDATE`;
	if (!key && required) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	return key;
}

/// Deletes the pending key with its wraps and the recovery requests that
/// target it; the deleted key or null.
export async function dropPending(tx: Tx, userId: string) {
	const pending = await tx.inactiveUserKey.findFirst({
		where: { userId, state: 'pending' },
	});
	if (!pending) return null;
	const { keyId } = pending;
	await tx.inactiveUserKey.delete({
		where: { userId_keyId: { userId, keyId } },
	});
	await tx.userKeyWrap.deleteMany({
		where: { userId, keyId, state: 'pending' },
	});
	await tx.recoveryRequest.deleteMany({
		where: { member: { userId }, userKeyId: keyId },
	});
	return pending;
}

/// A pending key for an account recovery by an org: `keyId` must be the
/// active one + 1 (409 K-VER). Replaces an earlier pending key with its wraps
/// and requests. Needs no proof: whoever sets it up has lost the active key.
/// The account's owner is mailed, so that they can cancel it.
export async function setPending(
	userId: string,
	input: {
		keyId: number;
		publicKey: string;
		password: Wrap;
		recovery: Wrap[];
		dataKeyWrap: string;
	}
) {
	const { keyId } = input;
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	const wraps = [
		row(userId, keyId, 'password', input.password),
		...recoveryRows(userId, keyId, input.recovery),
	].map((w) => ({ ...w, state: 'pending' }));
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const key = await lockUserKey(tx, userId);
		if (keyId !== key.keyId + 1) {
			throw new HttpError(409, ErrorCodes.KEY_VERSION);
		}
		await dropPending(tx, userId);
		await tx.inactiveUserKey.create({
			data: {
				userId,
				keyId,
				state: 'pending',
				publicKey,
				dataKeyWrap: input.dataKeyWrap,
			},
		});
		await tx.userKeyWrap.createMany({ data: wraps });
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'user.key.pending',
			targetType: 'user',
			targetId: userId,
			data: { keyId },
			request,
		});
	});
	if (!SMTP_HOST) return;
	const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
	await sendRecoveryMail(
		'recovery-requested',
		user.email,
		toLocale(user.locale) ?? 'en',
		{ name: user.name }
	);
}

/// Cancels the pending key with its wraps and requests (409 K-PEND without).
export async function cancelPending(userId: string) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		await lockUserKey(tx, userId);
		const pending = await dropPending(tx, userId);
		if (!pending) throw new HttpError(409, ErrorCodes.KEY_PENDING);
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'user.key.pending.cancel',
			targetType: 'user',
			targetId: userId,
			data: { keyId: pending.keyId },
			request,
		});
	});
}

/// A membership key's `privateWrap` after an emergency takeover: nothing
/// opens it until the org recovers it (2c) to the active account key. Such
/// keys are left out of what a rotation or restore re-wraps.
export const DROPPED_WRAP = '';

type GrantWrap = { vaultId: string; keyVersion: number; envelope: string };
// `keyId`: the membership key the wrap holds (checked to be current).
type MembershipKeyWrap = {
	memberId: string;
	keyId: number;
	privateWrap: string;
};

/// Every own user grant (all key versions, also while a vault rotates) and
/// every own membership key: what a rotation or a restore re-wraps.
export async function getEnvelopes(userId: string) {
	// One read transaction: one snapshot of both.
	const [grants, membershipKeys] = await prisma.$transaction([
		prisma.vaultGrant.findMany({
			// Emergency grants are the owner's to re-wrap, never the grantee's.
			where: {
				granteeType: 'user',
				granteeId: userId,
				emergencyContactId: null,
			},
			select: { vaultId: true, keyVersion: true, envelope: true },
			orderBy: [{ vaultId: 'asc' }, { keyVersion: 'asc' }],
		}),
		prisma.membershipKey.findMany({
			where: { userId, privateWrap: { not: DROPPED_WRAP } },
			select: {
				memberId: true,
				orgId: true,
				keyId: true,
				privateWrap: true,
			},
			orderBy: { memberId: 'asc' },
		}),
	]);
	return { grants, membershipKeys };
}

/// The active key row, locked, if the session proved it (403 K-PR: a key
/// switch committed since the proof). Every write of a wrap to the account
/// key takes it, so none lands wrapped to a key that is no longer active.
/// 404 K-NF without keys when `required`; otherwise an account without keys
/// passes, as in `provenKeyId`.
export async function lockProvenKey(
	tx: Tx,
	userId: string,
	provenKeyId: number,
	required = true
) {
	const key = await lockUserKey(tx, userId, required);
	if (key && key.keyId !== provenKeyId) {
		throw new HttpError(403, ErrorCodes.KEY_PROOF_REQUIRED);
	}
	return key;
}

/// One batch of restoring what sealed key `keyId` opened (404 K-NF without
/// it): own user grants and membership keys re-wrapped (a membership key
/// names its `keyId`, 409 K-SET once rotated), own folders and metas
/// sealed with the active data key at the `revision` the client read (409
/// S-CF once changed); anything else is 404 and the batch changes nothing.
/// Folders and metas get a new revision, so other devices reload them. The
/// wraps are idempotent; the first batch per key is audited.
export async function mergeSealed(
	userId: string,
	provenKeyId: number,
	keyId: number,
	input: {
		grants: GrantWrap[];
		membershipKeys: MembershipKeyWrap[];
		folders: { id: string; name: string; revision: number }[];
		metas: { itemId: string; data: string; revision: number }[];
		sends?: { id: string; ownerMeta: string }[];
		requests?: {
			id: string;
			privateKey: string;
			ownerMeta: string | null;
		}[];
	}
) {
	const request = authRequest.getStore();
	await prisma.$transaction(
		async (tx) => {
			await lockProvenKey(tx, userId, provenKeyId);
			const sealed = await tx.inactiveUserKey.findFirst({
				where: { userId, keyId, state: 'sealed' },
			});
			if (!sealed) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
			const updated = (count: number, code: ErrorCodes) => {
				if (count !== 1) throw new HttpError(404, code);
			};
			for (const { vaultId, keyVersion, envelope } of input.grants) {
				const { count } = await tx.vaultGrant.updateMany({
					where: {
						vaultId,
						keyVersion,
						granteeType: 'user',
						granteeId: userId,
						emergencyContactId: null,
					},
					data: { envelope },
				});
				updated(count, ErrorCodes.VAULT_NOT_FOUND);
			}
			for (const m of input.membershipKeys) {
				const { memberId, privateWrap } = m;
				const { count } = await tx.membershipKey.updateMany({
					where: { memberId, userId, keyId: m.keyId },
					data: { privateWrap },
				});
				// Rotated since the client read it: 409 K-SET.
				if (
					count === 0 &&
					(await tx.membershipKey.count({
						where: { memberId, userId },
					}))
				) {
					throw new HttpError(409, ErrorCodes.KEY_SET);
				}
				updated(count, ErrorCodes.KEY_NOT_FOUND);
			}
			// Changed on another device since the client read it.
			const conflict = () => new HttpError(409, ErrorCodes.CONFLICT);
			for (const { id, name, revision } of input.folders) {
				const { count } = await tx.folder.updateMany({
					where: { id, userId, revision },
					data: { name, revision: { increment: 1 } },
				});
				if (
					count === 0 &&
					(await tx.folder.count({ where: { id, userId } }))
				)
					throw conflict();
				updated(count, ErrorCodes.FOLDER_NOT_FOUND);
			}
			for (const { itemId, data, revision } of input.metas) {
				const { count } = await tx.itemUserMeta.updateMany({
					where: { itemId, userId, revision },
					data: { data, revision: { increment: 1 } },
				});
				if (
					count === 0 &&
					(await tx.itemUserMeta.count({ where: { itemId, userId } }))
				)
					throw conflict();
				updated(count, ErrorCodes.ITEM_NOT_FOUND);
			}
			// Sends and requests expire on their own: one gone is skipped.
			for (const { id, ownerMeta } of input.sends ?? []) {
				await tx.send.updateMany({
					where: { id, ownerId: userId },
					data: { ownerMeta },
				});
			}
			for (const { id, privateKey, ownerMeta } of input.requests ?? []) {
				await tx.sendRequest.updateMany({
					where: { id, ownerId: userId },
					data: { privateKey, ownerMeta },
				});
			}
			// The key row lock keeps two first batches from both recording.
			const restored = await tx.auditEvent.findFirst({
				where: {
					orgId: null,
					actorUserId: userId,
					action: 'user.key.restore',
					data: { path: '$.keyId', equals: keyId },
				},
			});
			if (restored) return;
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'user.key.restore',
				targetType: 'user',
				targetId: userId,
				data: { keyId },
				request,
			});
		},
		{ timeout: 60_000 }
	);
}

/// Gives up sealed key `keyId` with its wraps (404 K-NF without it): what
/// only it opened stays locked for good.
export async function deleteSealed(
	userId: string,
	provenKeyId: number,
	keyId: number
) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		await lockProvenKey(tx, userId, provenKeyId);
		const { count } = await tx.inactiveUserKey.deleteMany({
			where: { userId, keyId, state: 'sealed' },
		});
		if (count === 0) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
		await tx.userKeyWrap.deleteMany({
			where: { userId, keyId, state: 'sealed' },
		});
		await record(tx, {
			orgId: null,
			actorUserId: userId,
			action: 'user.key.sealed.delete',
			targetType: 'user',
			targetId: userId,
			data: { keyId },
			request,
		});
	});
}

/// Exactly `own`, each once (409 K-SET otherwise).
export function assertSet(own: string[], given: string[]) {
	const set = new Set(given);
	if (
		given.length !== own.length ||
		set.size !== own.length ||
		own.some((k) => !set.has(k))
	) {
		throw new HttpError(409, ErrorCodes.KEY_SET);
	}
}

/// A voluntary rotation of the account key, in one transaction: the new key
/// `keyId` (the active one + 1, 409 K-VER) with its password and recovery
/// wraps and the old data key wrapped to it; every own user grant (all
/// versions) and membership key re-wrapped (409 K-SET unless exactly all,
/// each membership key at its current `keyId`: one rotated meanwhile would
/// get a wrap of its old private key).
/// 409 K-PEND / K-SEAL while a pending or sealed key exists. The old wraps
/// are deleted, not sealed. Every key proof of the account goes, the
/// caller's too (tabs sharing the session may hold the old key); own
/// private vaults become `keyStale` (the old key knew their keys).
export async function rotate(
	userId: string,
	proven: { keyId: number },
	input: {
		keyId: number;
		publicKey: string;
		password: Wrap;
		recovery: Wrap[];
		dataKeyWrap: string;
		grants: GrantWrap[];
		membershipKeys: MembershipKeyWrap[];
	}
) {
	const { keyId } = input;
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	const wraps = [
		row(userId, keyId, 'password', input.password),
		...recoveryRows(userId, keyId, input.recovery),
	];
	const request = authRequest.getStore();
	await prisma.$transaction(
		async (tx) => {
			const key = await lockProvenKey(tx, userId, proven.keyId);
			// Locking reads: no own grant or membership key can appear (still
			// wrapped to the old key) between the check and the commit.
			const grants = await tx.$queryRaw<
				{ vaultId: string; keyVersion: number }[]
			>`
				SELECT vaultId, keyVersion FROM VaultGrant
				WHERE granteeType = 'user' AND granteeId = ${userId}
				AND emergencyContactId IS NULL FOR UPDATE`;
			const members = await tx.$queryRaw<
				{ memberId: string; keyId: number }[]
			>`
				SELECT memberId, keyId FROM MembershipKey
				WHERE userId = ${userId} AND privateWrap <> ${DROPPED_WRAP} FOR UPDATE`;
			// Plain reads only after the locks: their snapshot starts here.
			const inactive = await tx.inactiveUserKey.findMany({
				where: { userId },
			});
			if (inactive.some((k) => k.state === 'pending')) {
				throw new HttpError(409, ErrorCodes.KEY_PENDING);
			}
			if (inactive.length > 0) {
				throw new HttpError(409, ErrorCodes.KEY_SEALED);
			}
			if (keyId !== key.keyId + 1) {
				throw new HttpError(409, ErrorCodes.KEY_VERSION);
			}
			const grantKey = (g: { vaultId: string; keyVersion: number }) =>
				`${g.vaultId}:${g.keyVersion}`;
			assertSet(grants.map(grantKey), input.grants.map(grantKey));
			const memberKey = (m: { memberId: string; keyId: number }) =>
				`${m.memberId}:${m.keyId}`;
			assertSet(
				members.map(memberKey),
				input.membershipKeys.map(memberKey)
			);

			await tx.userKeys.update({
				where: { userId },
				data: {
					keyId,
					publicKey,
					dataKeyWrap: input.dataKeyWrap,
					createdAt: new Date(),
				},
			});
			// Emergency wraps too: they hold the old key (the owner's client
			// uploads new ones).
			await tx.userKeyWrap.deleteMany({ where: { userId } });
			await tx.userKeyWrap.createMany({ data: wraps });
			for (const { vaultId, keyVersion, envelope } of input.grants) {
				await tx.vaultGrant.updateMany({
					where: {
						vaultId,
						keyVersion,
						granteeType: 'user',
						granteeId: userId,
						emergencyContactId: null,
					},
					data: { envelope },
				});
			}
			for (const {
				memberId,
				keyId,
				privateWrap,
			} of input.membershipKeys) {
				await tx.membershipKey.updateMany({
					where: { memberId, keyId },
					data: { privateWrap },
				});
			}
			await tx.vault.updateMany({
				where: { ownerUserId: userId },
				data: { keyStale: true },
			});
			// Item grants to the old account key or wrapped from it.
			await exposeItems(tx, userGrants(userId));
			// Every session must prove the new key, the own one too: tabs
			// that share it may still hold the old key. Open challenges were
			// made for the old key.
			const sessionIds = (
				await tx.session.findMany({
					where: { userId },
					select: { id: true },
				})
			).map((s) => s.id);
			await tx.sessionKeyProof.deleteMany({
				where: { sessionId: { in: sessionIds } },
			});
			await tx.keyChallenge.deleteMany({
				where: { sessionId: { in: sessionIds } },
			});
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'user.key.rotate',
				targetType: 'user',
				targetId: userId,
				data: { keyId },
				request,
			});
		},
		{ timeout: 60_000 }
	);
}
