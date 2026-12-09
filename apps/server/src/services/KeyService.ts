import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError } from 'utils/http';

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

export async function getKeys(userId: string) {
	const key = await prisma.userKeys.findUnique({ where: { userId } });
	if (!key) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	const wraps = await prisma.userKeyWrap.findMany({
		where: { userId, state: 'active' },
		orderBy: { createdAt: 'asc' },
	});
	return { key, wraps };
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

async function replace(userId: string, type: string, wraps: Wrap[]) {
	const key = await prisma.userKeys.findUnique({ where: { userId } });
	if (!key) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	const data = wraps.map((wrap) => row(userId, key.keyId, type, wrap));
	await prisma.$transaction(async (tx) => {
		await tx.userKeyWrap.deleteMany({ where: { userId, type } });
		await tx.userKeyWrap.createMany({ data });
	});
}

export const replacePassword = (userId: string, password: Wrap) =>
	replace(userId, 'password', [password]);

export const replaceRecovery = (userId: string, recovery: Wrap[]) =>
	replace(userId, 'recovery_code', recovery);

export async function markRecoveryUsed(userId: string, id: string) {
	const { count } = await prisma.userKeyWrap.updateMany({
		where: { id, userId, type: 'recovery_code', state: 'active' },
		data: { state: 'used', usedAt: new Date() },
	});
	if (count !== 1) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
}
