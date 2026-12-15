import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { lockOrg, requireAccess } from 'services/VaultService';
import {
	assertWritable,
	notExpired,
	scopeOf,
} from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import { asItemNotFound, notFound as itemNotFound } from './ItemService';
import { Prisma, type Vault } from '../generated/prisma/client';

/// Single-item sharing (`ItemGrant`, docs/CLIENT.md "Item grants"): the item
/// key wrapped for a member or team of the item vault's organisation, or for
/// a person who shares an organisation with the owner of a private vault.
/// Only who manages the vault shares, changes and revokes.

type Tx = Prisma.TransactionClient;

/// At most this many grantees per item: each grant goes along with every
/// rotation of the item.
export const ITEM_GRANTS_MAX = 100;

export type GranteeType = 'member' | 'team' | 'user';

/// A grantee of a rotation: the key the new item key is wrapped to.
export type ItemRecipient = {
	granteeType: string;
	granteeId: string;
	role: string;
	keyId: number;
	publicKey: Uint8Array;
};

export type RotatedGrant = {
	granteeType: string;
	granteeId: string;
	keyId: number;
	envelope: string;
};

const notRecipient = () => new HttpError(404, ErrorCodes.ITEM_GRANT_RECIPIENT);

/// `manage` on the item's vault (never through an item grant), a live item
/// outside a data vault (403 DV-OP); 404 IT-NF otherwise. Pass `tx` after
/// `lockItem` to check again.
async function managed(userId: string, itemId: string, client: Tx = prisma) {
	const item = await client.item.findUnique({ where: { id: itemId } });
	if (!item || item.purgedAt) throw itemNotFound();
	const access = await asItemNotFound(() =>
		requireAccess(userId, item.vaultId, 'manage', client)
	);
	if (access.vault.dataFor) {
		throw new HttpError(403, ErrorCodes.DATA_VAULT_OP);
	}
	return { item, vault: access.vault };
}

/// The locks of a grant change: the org lock for an org vault; the vault
/// row, then the item row for a private one (a rotation holds the vault row,
/// a grantee's write the item row). Then `manage` checked again.
async function lockItem(tx: Tx, userId: string, itemId: string, vault: Vault) {
	if (vault.ownerOrgId) {
		await lockOrg(tx, vault.ownerOrgId);
	} else {
		await tx.$queryRaw`SELECT id FROM Vault WHERE id = ${vault.id} FOR UPDATE`;
		await tx.$queryRaw`SELECT id FROM Item WHERE id = ${itemId} FOR UPDATE`;
	}
	return managed(userId, itemId, tx);
}

/// Whether `a` and `b` are both active members of one organisation.
async function shareOrg(client: Tx, a: string, b: string) {
	const mine = await client.member.findMany({
		where: { userId: a, dormantAt: null, ...notExpired() },
		select: { organizationId: true },
	});
	if (!mine.length) return false;
	return (
		(await client.member.count({
			where: {
				userId: b,
				dormantAt: null,
				organizationId: { in: mine.map((m) => m.organizationId) },
			},
		})) > 0
	);
}

/// The key the caller wraps from in this vault: their membership key in an
/// org vault (409 M-NK without one), their account key otherwise.
export async function senderOf(client: Tx, userId: string, vault: Vault) {
	if (vault.ownerOrgId) {
		const key = await client.membershipKey.findFirst({
			where: { orgId: vault.ownerOrgId, userId },
		});
		if (!key) throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
		return { type: 'member', keyId: key.keyId } as const;
	}
	const key = await client.userKeys.findUnique({ where: { userId } });
	if (!key) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	return { type: 'user', keyId: key.keyId } as const;
}

/// The sender key the client wrapped from must be the current one: 409 M-VER
/// (membership key) or K-VER (account key) otherwise.
function assertSender(sender: { type: string; keyId: number }, keyId?: number) {
	if (keyId === sender.keyId) return;
	throw new HttpError(
		409,
		sender.type === 'member'
			? ErrorCodes.MEMBER_KEY_VERSION
			: ErrorCodes.KEY_VERSION
	);
}

/// A recipient the caller may share an item of `vault` with, and its current
/// key: in an org vault a member (not the caller, not a service account) or a
/// team of the organisation; in a private vault a person (not a service
/// account) who shares an organisation with the owner. Anyone else is 404
/// IG-RCP; a recipient without a key 409 M-NK / T-NK (404 K-NF for an
/// account), a stale team key 409 RO-ORD.
async function recipientOf(
	tx: Tx,
	userId: string,
	vault: Vault,
	type: string,
	id: string
) {
	const orgId = vault.ownerOrgId;
	if (orgId && type === 'member') {
		const member = await tx.member.findFirst({
			where: { id, organizationId: orgId, dormantAt: null },
			include: {
				membershipKey: true,
				user: { select: { serviceOrgId: true } },
			},
		});
		if (!member || member.userId === userId || member.user.serviceOrgId) {
			throw notRecipient();
		}
		if (!member.membershipKey) {
			throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
		}
		return { keyId: member.membershipKey.keyId };
	}
	if (orgId && type === 'team') {
		const team = await tx.team.findFirst({
			where: { id, organizationId: orgId, dormantAt: null },
			include: { key: true },
		});
		if (!team) throw notRecipient();
		if (!team.key) throw new HttpError(409, ErrorCodes.TEAM_NO_KEY);
		// A former holder could open a stale key: share after it rotated.
		if (team.key.stale) throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
		return { keyId: team.key.keyId };
	}
	if (!orgId && type === 'user') {
		const user = await tx.user.findUnique({
			where: { id },
			include: { keys: true },
		});
		if (
			!user ||
			id === userId ||
			user.serviceOrgId ||
			!(await shareOrg(tx, vault.ownerUserId ?? '', id))
		) {
			throw notRecipient();
		}
		if (!user.keys) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
		return { keyId: user.keys.keyId };
	}
	throw notRecipient();
}

type GrantRow = {
	id: string;
	granteeType: string;
	granteeId: string;
	granteeKeyId: number;
	role: string;
	keyVersion: number;
	createdBy: string;
	createdAt: Date;
};

const grantDto = (g: GrantRow, label?: { name?: string; email?: string }) => ({
	id: g.id,
	granteeType: g.granteeType,
	granteeId: g.granteeId,
	granteeKeyId: g.granteeKeyId,
	// A member's or person's name and email, a team's name.
	name: label?.name ?? null,
	email: label?.email ?? null,
	role: g.role,
	keyVersion: g.keyVersion,
	createdBy: g.createdBy,
	createdAt: g.createdAt,
});

/// Names for the grantees of `grants`.
async function labels(grants: GrantRow[]) {
	const ids = (type: string) =>
		grants.filter((g) => g.granteeType === type).map((g) => g.granteeId);
	const [members, teams, users] = await Promise.all([
		prisma.member.findMany({
			where: { id: { in: ids('member') } },
			include: { user: { select: { name: true, email: true } } },
		}),
		prisma.team.findMany({ where: { id: { in: ids('team') } } }),
		prisma.user.findMany({
			where: { id: { in: ids('user') } },
			select: { id: true, name: true, email: true },
		}),
	]);
	return new Map<string, { name?: string; email?: string }>([
		...members.map((m) => [`member:${m.id}`, m.user] as const),
		...teams.map((t) => [`team:${t.id}`, { name: t.name }] as const),
		...users.map((u) => [`user:${u.id}`, u] as const),
	]);
}

const labelled = async (grants: GrantRow[]) => {
	const names = await labels(grants);
	return grants.map((g) =>
		grantDto(g, names.get(`${g.granteeType}:${g.granteeId}`))
	);
};

/// The grants of an item (`manage` on its vault).
export async function list(userId: string, itemId: string) {
	await managed(userId, itemId);
	return labelled(
		await prisma.itemGrant.findMany({
			where: { itemId },
			orderBy: { createdAt: 'asc' },
		})
	);
}

const audited = (g: { granteeType: string; granteeId: string }) => ({
	granteeType: g.granteeType,
	granteeId: g.granteeId,
});

/// Shares the item (`manage` on its vault): its key `keyVersion` (the item's
/// current one, 409 RO-VER otherwise) wrapped from the caller's current
/// sender key `senderKeyId` to the recipient's current key `granteeKeyId`
/// (409 M-VER / K-VER for another). One grant per grantee (409 G-EX), at
/// most `ITEM_GRANTS_MAX` per item (409 IG-LIM).
export async function create(
	userId: string,
	itemId: string,
	input: {
		granteeType: GranteeType;
		granteeId: string;
		granteeKeyId: number;
		role: 'read' | 'write';
		keyVersion: number;
		senderKeyId: number;
		envelope: string;
	}
) {
	const { vault } = await managed(userId, itemId);
	const request = authRequest.getStore();
	return prisma.$transaction(async (tx) => {
		const { item, vault: fresh } = await lockItem(
			tx,
			userId,
			itemId,
			vault
		);
		await assertWritable(tx, scopeOf(fresh));
		if (input.keyVersion !== item.itemKeyVersion) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		assertSender(await senderOf(tx, userId, fresh), input.senderKeyId);
		const key = await recipientOf(
			tx,
			userId,
			fresh,
			input.granteeType,
			input.granteeId
		);
		if (key.keyId !== input.granteeKeyId) {
			throw new HttpError(
				409,
				input.granteeType === 'member'
					? ErrorCodes.MEMBER_KEY_VERSION
					: input.granteeType === 'team'
						? ErrorCodes.ROTATION_VERSION
						: ErrorCodes.KEY_VERSION
			);
		}
		const exists = () => new HttpError(409, ErrorCodes.GRANT_EXISTS);
		const grants = await tx.itemGrant.findMany({
			where: { itemId },
			select: { granteeType: true, granteeId: true },
		});
		if (
			grants.some(
				(g) =>
					g.granteeType === input.granteeType &&
					g.granteeId === input.granteeId
			)
		) {
			throw exists();
		}
		if (grants.length >= ITEM_GRANTS_MAX) {
			throw new HttpError(409, ErrorCodes.ITEM_GRANT_LIMIT);
		}
		const grant = await tx.itemGrant
			.create({
				data: {
					itemId,
					granteeType: input.granteeType,
					granteeId: input.granteeId,
					granteeKeyId: input.granteeKeyId,
					role: input.role,
					keyVersion: input.keyVersion,
					envelope: input.envelope,
					senderType: fresh.ownerOrgId ? 'member' : 'user',
					senderKeyId: input.senderKeyId,
					createdBy: userId,
				},
			})
			.catch((error: unknown) => {
				if (
					error instanceof Prisma.PrismaClientKnownRequestError &&
					error.code === 'P2002'
				) {
					throw exists();
				}
				throw error;
			});
		await record(tx, {
			orgId: fresh.ownerOrgId,
			actorUserId: userId,
			action: 'item.grant.create',
			targetType: 'item',
			targetId: itemId,
			data: { itemId, ...audited(grant), role: input.role },
			request,
		});
		return (await labelled([grant]))[0];
	});
}

/// A grant of the item (404 G-NF).
async function grantOf(tx: Tx, itemId: string, grantId: string) {
	const grant = await tx.itemGrant.findFirst({
		where: { id: grantId, itemId },
	});
	if (!grant) throw new HttpError(404, ErrorCodes.GRANT_NOT_FOUND);
	return grant;
}

/// A new role (`read` or `write`) for a grant; the key stays.
export async function update(
	userId: string,
	itemId: string,
	grantId: string,
	role: 'read' | 'write'
) {
	const { vault } = await managed(userId, itemId);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const { vault: fresh } = await lockItem(tx, userId, itemId, vault);
		await assertWritable(tx, scopeOf(fresh));
		const grant = await grantOf(tx, itemId, grantId);
		if (grant.role === role) return;
		await tx.itemGrant.updateMany({
			where: {
				itemId,
				granteeType: grant.granteeType,
				granteeId: grant.granteeId,
			},
			data: { role },
		});
		await record(tx, {
			orgId: fresh.ownerOrgId,
			actorUserId: userId,
			action: 'item.grant.update',
			targetType: 'item',
			targetId: itemId,
			data: { itemId, ...audited(grant), from: grant.role, to: role },
			request,
		});
	});
}

/// The grantee loses the item at once; its key should then be rotated
/// (`keyStale`), which the next client with `manage` on the vault does.
export async function revoke(userId: string, itemId: string, grantId: string) {
	const { vault } = await managed(userId, itemId);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		const { vault: fresh } = await lockItem(tx, userId, itemId, vault);
		const grant = await grantOf(tx, itemId, grantId);
		await tx.itemGrant.deleteMany({
			where: {
				itemId,
				granteeType: grant.granteeType,
				granteeId: grant.granteeId,
			},
		});
		await tx.item.update({
			where: { id: itemId },
			data: { keyStale: true },
		});
		await record(tx, {
			orgId: fresh.ownerOrgId,
			actorUserId: userId,
			action: 'item.grant.delete',
			targetType: 'item',
			targetId: itemId,
			data: { itemId, ...audited(grant) },
			request,
		});
	});
}

/// The people the caller may share an item of their private vault with, and
/// who may have wrapped one for them: every other active member (no service
/// account) of the caller's organisations, with their account key. Nobody
/// outside those organisations, and no search.
export async function people(userId: string) {
	const mine = await prisma.member.findMany({
		where: { userId, dormantAt: null, ...notExpired() },
		select: { organizationId: true },
	});
	if (!mine.length) return [];
	const others = await prisma.member.findMany({
		where: {
			organizationId: { in: mine.map((m) => m.organizationId) },
			dormantAt: null,
			userId: { not: userId },
			user: { serviceOrgId: null },
		},
		select: {
			userId: true,
			user: { select: { name: true, email: true, keys: true } },
		},
		orderBy: { createdAt: 'asc' },
	});
	const seen = new Set<string>();
	return others
		.filter((m) => !seen.has(m.userId) && seen.add(m.userId))
		.map((m) => ({
			userId: m.userId,
			name: m.user.name,
			email: m.user.email,
			key: m.user.keys && {
				keyId: m.user.keys.keyId,
				publicKey: toBase64(m.user.keys.publicKey),
			},
		}));
}

/// Per item of `vault` (of `itemIds`), the grantees a new item key goes to,
/// with their current keys: each grant's grantee while it still counts (a
/// member or team of the vault's org, not dormant, with a key; a person who
/// still shares an org with the owner). The others are left out: their
/// grants go with the old key. A stale team key must rotate first: 409
/// RO-ORD.
export async function itemRecipients(
	client: Tx,
	vault: Vault,
	itemIds: string[]
) {
	const result = new Map<string, ItemRecipient[]>();
	if (!itemIds.length) return result;
	const grants = await client.itemGrant.findMany({
		where: { itemId: { in: itemIds } },
		orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
	});
	if (!grants.length) return result;
	const ids = (type: string) => [
		...new Set(
			grants.filter((g) => g.granteeType === type).map((g) => g.granteeId)
		),
	];
	const orgId = vault.ownerOrgId;
	const keys = new Map<
		string,
		{ keyId: number; publicKey: Uint8Array; stale?: boolean }
	>();
	if (orgId) {
		for (const m of await client.member.findMany({
			where: {
				id: { in: ids('member') },
				organizationId: orgId,
				dormantAt: null,
				user: { serviceOrgId: null },
			},
			include: { membershipKey: true },
		})) {
			if (m.membershipKey) keys.set(`member:${m.id}`, m.membershipKey);
		}
		for (const t of await client.team.findMany({
			where: {
				id: { in: ids('team') },
				organizationId: orgId,
				dormantAt: null,
			},
			include: { key: true },
		})) {
			if (t.key) keys.set(`team:${t.id}`, t.key);
		}
	} else if (vault.ownerUserId) {
		const owner = vault.ownerUserId;
		const orgs = (
			await client.member.findMany({
				where: { userId: owner, dormantAt: null },
				select: { organizationId: true },
			})
		).map((m) => m.organizationId);
		const sharing = new Set(
			(
				await client.member.findMany({
					where: {
						userId: { in: ids('user') },
						organizationId: { in: orgs },
						dormantAt: null,
						user: { serviceOrgId: null },
					},
					select: { userId: true },
				})
			).map((m) => m.userId)
		);
		for (const k of await client.userKeys.findMany({
			where: { userId: { in: [...sharing] } },
		})) {
			keys.set(`user:${k.userId}`, k);
		}
	}
	for (const g of grants) {
		const key = keys.get(`${g.granteeType}:${g.granteeId}`);
		if (!key) continue;
		if (key.stale && g.granteeType === 'team') {
			throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
		}
		const list = result.get(g.itemId) ?? [];
		if (
			list.some(
				(r) =>
					r.granteeType === g.granteeType &&
					r.granteeId === g.granteeId
			)
		) {
			continue;
		}
		list.push({
			granteeType: g.granteeType,
			granteeId: g.granteeId,
			role: g.role,
			keyId: key.keyId,
			publicKey: key.publicKey,
		});
		result.set(g.itemId, list);
	}
	return result;
}

export const recipientDto = (r: ItemRecipient) => ({
	...r,
	publicKey: toBase64(r.publicKey),
});

/// A rotation gave item `itemId` the new key `keyVersion`: its grants are
/// replaced by `given`, wrapped from the caller's current sender key
/// `senderKeyId` (409 M-VER / K-VER for another) to exactly the item's
/// recipients (`itemRecipients`) at their current keys (409 RO-SET with
/// `{ itemId }` otherwise: the client reads the item again). The grants of
/// recipients that no longer count go.
export async function replaceGrants(
	tx: Tx,
	userId: string,
	vault: Vault,
	itemId: string,
	keyVersion: number,
	given: RotatedGrant[] = [],
	senderKeyId?: number
) {
	const recipients = (await itemRecipients(tx, vault, [itemId])).get(itemId);
	const want = new Map(
		(recipients ?? []).map((r) => [`${r.granteeType}:${r.granteeId}`, r])
	);
	const keys = new Set(given.map((g) => `${g.granteeType}:${g.granteeId}`));
	if (
		keys.size !== given.length ||
		keys.size !== want.size ||
		given.some(
			(g) =>
				want.get(`${g.granteeType}:${g.granteeId}`)?.keyId !== g.keyId
		)
	) {
		throw new HttpError(409, ErrorCodes.ROTATION_SET, undefined, {
			itemId,
		});
	}
	await tx.itemGrant.deleteMany({ where: { itemId } });
	if (!given.length) return;
	const sender = await senderOf(tx, userId, vault);
	assertSender(sender, senderKeyId);
	await tx.itemGrant.createMany({
		data: given.map((g) => ({
			itemId,
			granteeType: g.granteeType,
			granteeId: g.granteeId,
			granteeKeyId: g.keyId,
			role: want.get(`${g.granteeType}:${g.granteeId}`)!.role,
			keyVersion,
			envelope: g.envelope,
			senderType: sender.type,
			senderKeyId: sender.keyId,
			createdBy: userId,
		})),
	});
}

/// Items with grants of this member: their keys go to new ones when it
/// leaves, sleeps (WireCloud) or rotates its membership key (`member` grants
/// to it, and those it wrapped as sender in its org).
export const memberGrants = (member: {
	id: string;
	organizationId: string;
	userId: string;
}): Prisma.ItemGrantWhereInput => ({
	OR: [
		{ granteeType: 'member', granteeId: member.id },
		{
			senderType: 'member',
			createdBy: member.userId,
			item: { vault: { ownerOrgId: member.organizationId } },
		},
	],
});

/// Items with grants a person's account key is part of: as grantee, as
/// sender, or as owner of the private vault.
export const userGrants = (userId: string): Prisma.ItemGrantWhereInput => ({
	OR: [
		{ granteeType: 'user', granteeId: userId },
		{ senderType: 'user', createdBy: userId },
		{ granteeType: 'user', item: { vault: { ownerUserId: userId } } },
	],
});
