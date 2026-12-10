import prisma from 'database';
import { SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { sendRecoveryMail } from 'lib/mails';
import { authRequest, record } from 'services/AuditService';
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

function row(userId: string, keyId: number, type: string, wrap: Wrap) {
	for (const [name, [min, max]] of Object.entries(KDF_BOUNDS)) {
		const value = wrap.kdfParams[name as 'm' | 't' | 'p'];
		if (value < min || value > max) {
			throw new HttpError(
				400,
				ErrorCodes.INVALID_PAYLOAD,
				`kdfParams.${name} must be between ${min} and ${max}`
			);
		}
	}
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
			where: { userId, state: { in: ['active', 'sealed'] } },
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
	type: string,
	wraps: Wrap[]
) {
	await prisma.$transaction(async (tx) => {
		const key = await lockUserKey(tx, userId);
		if (key.keyId !== provenKeyId) {
			throw new HttpError(403, ErrorCodes.KEY_PROOF_REQUIRED);
		}
		const data = wraps.map((wrap) => row(userId, key.keyId, type, wrap));
		// Only the active key's: pending and sealed wraps stay.
		await tx.userKeyWrap.deleteMany({
			where: {
				userId,
				type,
				keyId: key.keyId,
				state: { in: ['active', 'used'] },
			},
		});
		await tx.userKeyWrap.createMany({ data });
	});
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
/// cancellation wait for each other on it. Take it after the org lock. 404
/// K-NF without keys when `required`.
export async function lockUserKey(tx: Tx, userId: string, required = true) {
	const [key] = await tx.$queryRaw<{ keyId: number }[]>`
		SELECT keyId FROM UserKeys WHERE userId = ${userId} FOR UPDATE`;
	if (!key && required) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	return key;
}

/// Deletes the pending key with its wraps and the recovery requests that
/// target it; the deleted key or null.
async function dropPending(tx: Tx, userId: string) {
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
