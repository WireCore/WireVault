import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { vaultDto } from 'utils/dto';
import { conflict } from 'utils/revision';
import { Prisma } from '../generated/prisma/client';

export type Role = 'read' | 'write' | 'manage';
const RANK = new Map<string, number>([
	['read', 1],
	['write', 2],
	['manage', 3],
]);

const notFound = () => new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);

/// The user's grant on the vault, or 404 VA-NF without an active one (so
/// nothing leaks about whether the vault exists), or 403 when the role is too
/// weak for `need`.
export async function requireAccess(
	userId: string,
	vaultId: string,
	need: Role
) {
	const grant = await prisma.vaultGrant.findFirst({
		where: {
			vaultId,
			granteeType: 'user',
			granteeId: userId,
			state: 'active',
		},
		orderBy: { keyVersion: 'desc' },
	});
	if (!grant) throw notFound();
	// Deny unless the rank is known and high enough (unknown roles fail closed).
	if ((RANK.get(grant.role) ?? 0) < (RANK.get(need) ?? Infinity)) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	return grant;
}

export async function listForUser(userId: string) {
	const grants = await prisma.vaultGrant.findMany({
		where: { granteeType: 'user', granteeId: userId, state: 'active' },
		include: { vault: true },
	});
	return grants.map((g) => vaultDto(g.vault, g));
}

export async function create(
	userId: string,
	input: {
		id: string;
		name: string;
		keyVersion: number;
		grant: { envelope: string };
	}
) {
	const exists = () => new HttpError(409, ErrorCodes.VAULT_EXISTS);
	if (await prisma.vault.findUnique({ where: { id: input.id } })) {
		throw exists();
	}
	try {
		return await createRows(userId, input);
	} catch (error) {
		// A parallel create of the same id won the race.
		if (
			error instanceof Prisma.PrismaClientKnownRequestError &&
			error.code === 'P2002'
		) {
			throw exists();
		}
		throw error;
	}
}

function createRows(
	userId: string,
	input: {
		id: string;
		name: string;
		keyVersion: number;
		grant: { envelope: string };
	}
) {
	return prisma.$transaction(async (tx) => {
		const vault = await tx.vault.create({
			data: {
				id: input.id,
				ownerUserId: userId,
				name: input.name,
				keyVersion: input.keyVersion,
			},
		});
		const grant = await tx.vaultGrant.create({
			data: {
				vaultId: input.id,
				granteeType: 'user',
				granteeId: userId,
				role: 'manage',
				keyVersion: input.keyVersion,
				envelope: input.grant.envelope,
			},
		});
		return vaultDto(vault, grant);
	});
}

async function currentOrGone(
	id: string,
	grant: Parameters<typeof vaultDto>[1]
) {
	const current = await prisma.vault.findUnique({ where: { id } });
	return current ? conflict(vaultDto(current, grant)) : notFound();
}

export async function rename(
	userId: string,
	id: string,
	revision: number,
	name: string
) {
	const grant = await requireAccess(userId, id, 'manage');
	const { count } = await prisma.vault.updateMany({
		where: { id, revision },
		data: { name, revision: { increment: 1 } },
	});
	if (count === 0) throw await currentOrGone(id, grant);
	return { revision: revision + 1 };
}

/// Only an empty vault goes: every item must be a tombstone.
export async function remove(userId: string, id: string, revision: number) {
	const grant = await requireAccess(userId, id, 'manage');
	await prisma.$transaction(async (tx) => {
		// Lock the row first: an item insert takes a shared lock on it through
		// its foreign key, so none can commit between the count and the delete.
		await tx.$queryRaw`SELECT id FROM Vault WHERE id = ${id} FOR UPDATE`;
		if (await tx.item.count({ where: { vaultId: id, purgedAt: null } })) {
			throw new HttpError(409, ErrorCodes.VAULT_NOT_EMPTY);
		}
		const { count } = await tx.vault.deleteMany({
			where: { id, revision },
		});
		if (count === 0) throw await currentOrGone(id, grant);
	});
}
