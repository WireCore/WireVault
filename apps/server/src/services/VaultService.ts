import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { conflict } from 'utils/revision';

export type Role = 'read' | 'write' | 'manage';
const RANK: Record<Role, number> = { read: 1, write: 2, manage: 3 };

const dto = (v: {
	id: string;
	name: string;
	keyVersion: number;
	travelSafe: boolean;
	approvalRequired: boolean;
	revision: number;
}) => ({
	id: v.id,
	name: v.name,
	keyVersion: v.keyVersion,
	travelSafe: v.travelSafe,
	approvalRequired: v.approvalRequired,
	revision: v.revision,
});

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
	if (RANK[grant.role as Role] < RANK[need]) {
		throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
	}
	return grant;
}

export async function listForUser(userId: string) {
	const grants = await prisma.vaultGrant.findMany({
		where: { granteeType: 'user', granteeId: userId, state: 'active' },
		include: { vault: true },
	});
	return grants.map((g) => ({
		...dto(g.vault),
		role: g.role,
		grant: {
			keyVersion: g.keyVersion,
			envelope: g.envelope,
		},
	}));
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
	if (await prisma.vault.findUnique({ where: { id: input.id } })) {
		throw new HttpError(409, ErrorCodes.INVALID_PAYLOAD, 'vault id exists');
	}
	return prisma.$transaction(async (tx) => {
		const vault = await tx.vault.create({
			data: {
				id: input.id,
				ownerUserId: userId,
				name: input.name,
				keyVersion: input.keyVersion,
			},
		});
		await tx.vaultGrant.create({
			data: {
				vaultId: input.id,
				granteeType: 'user',
				granteeId: userId,
				role: 'manage',
				keyVersion: input.keyVersion,
				envelope: input.grant.envelope,
			},
		});
		return dto(vault);
	});
}

async function currentOrGone(id: string) {
	const current = await prisma.vault.findUnique({ where: { id } });
	return current ? conflict(dto(current)) : notFound();
}

export async function rename(
	userId: string,
	id: string,
	revision: number,
	name: string
) {
	await requireAccess(userId, id, 'manage');
	const { count } = await prisma.vault.updateMany({
		where: { id, revision },
		data: { name, revision: { increment: 1 } },
	});
	if (count === 0) throw await currentOrGone(id);
	return { revision: revision + 1 };
}

/// Only an empty vault goes: every item must be a tombstone.
export async function remove(userId: string, id: string, revision: number) {
	await requireAccess(userId, id, 'manage');
	await prisma.$transaction(async (tx) => {
		if (await tx.item.count({ where: { vaultId: id, purgedAt: null } })) {
			throw new HttpError(409, ErrorCodes.VAULT_NOT_EMPTY);
		}
		const { count } = await tx.vault.deleteMany({
			where: { id, revision },
		});
		if (count === 0) throw await currentOrGone(id);
	});
}
