import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { assertRecipients } from 'services/TeamKeyService';
import {
	itemRecipients,
	recipientDto,
	replaceGrants,
	type RotatedGrant,
} from 'services/ItemGrantService';
import { asItemNotFound, notFound as itemNotFound } from 'services/ItemService';
import { lockProvenKey } from 'services/KeyService';
import {
	assertDataWriter,
	assertNotDataVault,
	lockOrg,
	requireAccess,
	type Role,
	type VaultRow,
} from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { itemDto } from 'utils/dto';
import { HttpError, toBase64 } from 'utils/http';
import { conflict } from 'utils/revision';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/// Without a batch for this long, another `manage` client may take over.
const TAKEOVER_MS = 10 * 60_000;

export type RotationGrant = {
	granteeType: string;
	granteeId: string;
	role: string;
	keyId: number;
	envelope: string;
};

/// The folder tree of a rotated vault under the new key, or `dropped`.
export type RotationFolders = {
	data?: string;
	dropped?: true;
	revision: number;
};

export type RotationItem = {
	id: string;
	revision: number;
	itemKey?: string;
	itemKeyVersion?: number;
	vaultKeyVersion: number;
	data?: string;
	history?: { revision: number; data: string; itemKeyVersion: number }[];
	orgMeta?: {
		data?: string;
		itemKeyVersion?: number;
		revision: number;
		dropped?: true;
	};
	attachments?: { id: string; meta: string; itemKeyVersion: number }[];
	/// The item grants, wrapped to the new item key for exactly the item's
	/// recipients, from the sender key `senderKeyId` (`replaceGrants`).
	grants?: RotatedGrant[];
	senderKeyId?: number;
};

type Request = ReturnType<typeof authRequest.getStore>;

const refused = (code: ErrorCodes, body?: object) =>
	new HttpError(409, code, undefined, body);
const invalid = (detail: string) =>
	new HttpError(400, ErrorCodes.INVALID_PAYLOAD, detail);

/// The versions of a rotation: the running one, or the next.
const versions = (v: VaultRow) =>
	v.rotatingTo === null
		? { fromVersion: v.keyVersion, toVersion: v.keyVersion + 1 }
		: { fromVersion: v.rotatingTo - 1, toVersion: v.rotatingTo };

const running = (v: VaultRow) =>
	v.rotatingTo === null
		? null
		: { by: v.rotationBy, heartbeatAt: v.rotationHeartbeatAt };

/// One page of the items still to rotate: at most this many bytes of data,
/// history and attachment metadata (one item always fits alone: at most
/// 3.5 MiB plus 100 attachments of at most 2048 characters, about 3.7 MiB).
const PAGE_BYTES = 3.75 * 1024 * 1024;

/// `need` on the vault; a private one only for its owner (404 VA-NF), an org
/// data vault only for owners and admins (403 DV-ROLE).
async function rotatable(
	userId: string,
	vaultId: string,
	need: Role,
	client?: Tx
) {
	const access = await requireAccess(userId, vaultId, need, client);
	if (!access.orgId && access.vault.ownerUserId !== userId) {
		throw new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);
	}
	await assertDataWriter(userId, access, client);
	return access;
}

/// `need` on the vault, then `change` with `need` checked again: an org
/// vault under the org lock; a private one under the owner's account key
/// row (proven as `provenKeyId`, 403 K-PR: its grant is wrapped to it; taken
/// first, as a key rotation does) and then the vault row.
async function locked<T>(
	userId: string,
	provenKeyId: number,
	vaultId: string,
	need: Role,
	change: (tx: Tx, vault: VaultRow) => Promise<T>
) {
	const { orgId } = await rotatable(userId, vaultId, need);
	return prisma.$transaction(
		async (tx) => {
			if (orgId) {
				await lockOrg(tx, orgId);
			} else {
				await lockProvenKey(tx, userId, provenKeyId);
				await tx.$queryRaw`SELECT id FROM Vault WHERE id = ${vaultId} FOR UPDATE`;
			}
			const { vault } = await rotatable(userId, vaultId, need, tx);
			return change(tx, vault);
		},
		{ timeout: 60_000 }
	);
}

/// The vault's active grants but those of dormant members and teams and
/// emergency grants (the owner's client uploads those anew, from the next
/// key version on).
async function grantsToRotate(tx: Tx, vault: VaultRow) {
	const where = {
		organizationId: vault.ownerOrgId ?? '',
		dormantAt: { not: null },
	};
	const select = { id: true };
	const dormant = vault.ownerOrgId
		? await tx.member.findMany({ where, select })
		: [];
	const dormantTeams = vault.ownerOrgId
		? await tx.team.findMany({ where, select })
		: [];
	return {
		vaultId: vault.id,
		state: 'active',
		emergencyContactId: null,
		NOT: [
			{
				granteeType: 'member',
				granteeId: { in: dormant.map((m) => m.id) },
			},
			{
				granteeType: 'team',
				granteeId: { in: dormantTeams.map((t) => t.id) },
			},
		],
	} satisfies Prisma.VaultGrantWhereInput;
}

/// Everyone the new vault key goes to: each grantee of the vault once (any
/// key version), with the role of its newest grant and its current key: a
/// member's membership key, a team's team key, the org key, the owner's
/// account key (private vault). A stale team or
/// org key must be rotated first: 409 RO-ORD. A stale membership key is
/// wrapped to as usual: its member's own rotation re-wraps the grant. A
/// dormant member or team gets nothing (`grantsToRotate`): their grants go
/// with the old version, so a dormant team's stale key never holds it back.
async function recipientsOf(tx: Tx, vault: VaultRow) {
	const grants = await tx.vaultGrant.findMany({
		where: await grantsToRotate(tx, vault),
		orderBy: [{ keyVersion: 'asc' }, { createdAt: 'asc' }],
	});
	// The newest grant of each grantee wins.
	const byGrantee = new Map(
		grants.map((g) => [`${g.granteeType}:${g.granteeId}`, g])
	);
	const ids = (type: string) =>
		[...byGrantee.values()]
			.filter((g) => g.granteeType === type)
			.map((g) => g.granteeId);
	const keys = new Map<
		string,
		{ keyId: number; publicKey: Uint8Array; stale?: boolean }
	>([
		...(
			await tx.membershipKey.findMany({
				where: { memberId: { in: ids('member') } },
			})
		).map((k) => [`member:${k.memberId}`, k] as const),
		...(
			await tx.teamKey.findMany({
				where: { teamId: { in: ids('team') } },
			})
		).map((k) => [`team:${k.teamId}`, k] as const),
		...(
			await tx.orgKey.findMany({ where: { orgId: { in: ids('org') } } })
		).map((k) => [`org:${k.orgId}`, k] as const),
		...(
			await tx.userKeys.findMany({
				where: { userId: { in: ids('user') } },
			})
		).map((k) => [`user:${k.userId}`, k] as const),
	]);
	return [...byGrantee].map(([grantee, g]) => {
		const key = keys.get(grantee);
		// Grants exist only while their grantee's key does.
		if (!key) throw new Error(`no key for ${grantee}`);
		if (key.stale && g.granteeType !== 'member') {
			throw refused(ErrorCodes.ROTATION_ORDER);
		}
		return {
			granteeType: g.granteeType,
			granteeId: g.granteeId,
			role: g.role,
			keyId: key.keyId,
			publicKey: key.publicKey,
		};
	});
}

/// Live items still to rotate: on an older vault key, or with a history
/// entry on another item key than the item's.
async function remaining(tx: Tx, vaultId: string, toVersion: number) {
	const [row] = await tx.$queryRaw<{ n: bigint }[]>`
		SELECT COUNT(*) AS n FROM Item i
		WHERE i.vaultId = ${vaultId} AND i.purgedAt IS NULL
		AND (i.vaultKeyVersion < ${toVersion} OR EXISTS (
			SELECT 1 FROM ItemHistory h
			WHERE h.itemId = i.id AND h.itemKeyVersion <> i.itemKeyVersion))`;
	return Number(row.n);
}

/// What a `manage` client needs to start or continue a rotation.
export async function info(userId: string, vaultId: string) {
	const { vault } = await rotatable(userId, vaultId, 'manage');
	const { fromVersion, toVersion } = versions(vault);
	const recipients = await recipientsOf(prisma, vault);
	const tree = await prisma.vault.findUnique({
		where: { id: vaultId },
		select: { folders: true, foldersRevision: true },
	});
	if (!tree) throw new HttpError(404, ErrorCodes.VAULT_NOT_FOUND);
	return {
		fromVersion,
		toVersion,
		// The sealed name, picture and folder tree under the current key and
		// whether a rotation is due.
		name: vault.name,
		icon: vault.icon,
		...tree,
		keyStale: vault.keyStale,
		rotating:
			vault.rotatingTo === null
				? null
				: { ...running(vault)!, link: vault.rotationLink },
		recipients: recipients.map((r) => ({
			...r,
			publicKey: toBase64(r.publicKey),
		})),
		remaining: await remaining(prisma, vaultId, toVersion),
	};
}

/// Starts a rotation N → N + 1 (`manage`): the new grants for exactly the
/// recipients and the name under the new key; `keyVersion` moves to N + 1 at
/// once, the old grants stay until `complete`. While one runs: the rotating
/// client resumes, another takes over once the heartbeat is older than 10
/// minutes (same versions, `name` and `grants` are not needed), otherwise 409
/// RO-RUN with `{ by, heartbeatAt }`. A stored folder tree comes along under
/// the new key and keeps its revision, or goes with `dropped` (it did not
/// open; audited); without either, or read at another revision, 409 RO-FOLD.
export function start(
	userId: string,
	provenKeyId: number,
	vaultId: string,
	input: {
		fromVersion: number;
		toVersion: number;
		name?: string;
		icon?: string;
		folders?: RotationFolders;
		link?: string;
		grants?: RotationGrant[];
	}
) {
	const request = authRequest.getStore();
	return locked(userId, provenKeyId, vaultId, 'manage', async (tx, vault) => {
		const { fromVersion, toVersion } = versions(vault);
		if (vault.rotatingTo !== null) {
			const beat = vault.rotationHeartbeatAt?.getTime() ?? 0;
			if (
				vault.rotationBy !== userId &&
				Date.now() - beat < TAKEOVER_MS
			) {
				throw refused(ErrorCodes.ROTATION_RUNNING, running(vault)!);
			}
		}
		if (
			input.fromVersion !== fromVersion ||
			input.toVersion !== toVersion
		) {
			throw refused(ErrorCodes.ROTATION_VERSION);
		}
		if (vault.rotatingTo !== null) {
			await tx.vault.update({
				where: { id: vaultId },
				data: { rotationBy: userId, rotationHeartbeatAt: new Date() },
			});
			return;
		}
		if (!input.name || !input.link || !input.grants) {
			throw invalid('name, link and grants');
		}
		const hasTree = await tx.vault.count({
			where: { id: vaultId, folders: { not: null } },
		});
		const stored = hasTree ? vault.foldersRevision : null;
		if ((input.folders?.revision ?? null) !== stored) {
			throw refused(ErrorCodes.ROTATION_FOLDERS);
		}
		assertRecipients(await recipientsOf(tx, vault), input.grants);
		await tx.vaultGrant.createMany({
			data: input.grants.map((g) => ({
				vaultId,
				granteeType: g.granteeType,
				granteeId: g.granteeId,
				role: g.role,
				keyVersion: toVersion,
				envelope: g.envelope,
			})),
		});
		// The new key covers every loss so far; a loss from now on marks the
		// vault again, for one more rotation after this one.
		await tx.vault.update({
			where: { id: vaultId },
			data: {
				name: input.name,
				// One that does not come along is lost with the old key.
				icon: input.icon ?? null,
				folders: input.folders?.data ?? null,
				...(input.folders?.dropped && {
					foldersRevision: { increment: 1 },
				}),
				keyVersion: toVersion,
				revision: { increment: 1 },
				keyStale: false,
				rotatingTo: toVersion,
				rotationBy: userId,
				rotationHeartbeatAt: new Date(),
				rotationLink: input.link,
			},
		});
		if (input.folders?.dropped) {
			await record(tx, {
				orgId: vault.ownerOrgId,
				actorUserId: userId,
				action: 'vault.folders.drop',
				targetType: 'vault',
				targetId: vaultId,
				data: { vaultId, reason: 'unreadable' },
				request,
			});
		}
	});
}

/// One batch of rotated items (`write`: a writer rotates an item before
/// saving it). Each applies if still at its `revision`, otherwise it is in
/// `conflicts`. A live item brings its new key, data and its whole history;
/// a tombstone only moves to the new version. Content edits stay where they
/// were (`editedAt`); the revision goes up. Only the rotating client's
/// batches count as heartbeat. A stored folder and org collection assignment
/// (`orgMeta`) comes along under the new item key and keeps its revision,
/// or goes with `dropped` (it did not open; audited); one missing, sent
/// without a stored one or of another revision puts the item in `conflicts`.
/// Its attachments (409 RO-ATT) and item grants (409 RO-SET, both with
/// `{ itemId }`) move to the new item key as `applyEntry` checks them.
export function rotateItems(
	userId: string,
	provenKeyId: number,
	vaultId: string,
	entries: RotationItem[]
) {
	const request = authRequest.getStore();
	return locked(userId, provenKeyId, vaultId, 'write', async (tx, vault) => {
		const toVersion = vault.rotatingTo;
		if (
			toVersion === null ||
			entries.some((e) => e.vaultKeyVersion !== toVersion)
		) {
			throw refused(ErrorCodes.ROTATION_VERSION);
		}
		const items = await tx.item.findMany({
			where: { vaultId, id: { in: entries.map((e) => e.id) } },
			include: {
				history: { select: { revision: true } },
				orgMeta: { select: { revision: true } },
			},
		});
		const byId = new Map(items.map((i) => [i.id, i]));
		const conflicts: string[] = [];
		for (const e of entries) {
			const item = byId.get(e.id);
			if (
				!item ||
				!(await applyEntry(
					tx,
					userId,
					vault,
					e,
					item,
					toVersion,
					request
				))
			) {
				conflicts.push(e.id);
			}
		}
		if (vault.rotationBy === userId) {
			await tx.vault.update({
				where: { id: vaultId },
				data: { rotationHeartbeatAt: new Date() },
				select: { id: true },
			});
		}
		return {
			conflicts,
			remaining: await remaining(tx, vaultId, toVersion),
		};
	});
}

type StoredItem = {
	revision: number;
	purgedAt: Date | null;
	history: { revision: number }[];
	orgMeta: { revision: number } | null;
};

/// One rotated item (`rotateItems`, `rotateItemKey`): applies if it is still
/// at its `revision`, else false (a conflict). A live item brings its new
/// key, data and whole history, its attachments' metadata and its grants
/// under the new key (and is no longer `keyStale`); a tombstone only moves
/// to vault key `toVersion`. Content edits stay where they were
/// (`editedAt`); the revision goes up.
async function applyEntry(
	tx: Tx,
	userId: string,
	vault: VaultRow,
	e: RotationItem,
	item: StoredItem,
	toVersion: number,
	request: Request
) {
	if (item.revision !== e.revision) return false;
	const live = !item.purgedAt;
	if (live) assertComplete(e, item.history);
	// An org meta set, changed or removed since the client's page: as if the
	// item had changed.
	if (
		live &&
		(item.orgMeta?.revision ?? null) !== (e.orgMeta?.revision ?? null)
	) {
		return false;
	}
	// Conditional again: the same id twice in one batch.
	const { count } = await tx.item.updateMany({
		where: { id: e.id, revision: e.revision },
		data: {
			vaultKeyVersion: toVersion,
			revision: { increment: 1 },
			...(live && {
				itemKey: e.itemKey,
				itemKeyVersion: e.itemKeyVersion,
				data: e.data,
				keyStale: false,
			}),
		},
	});
	if (count === 0) return false;
	if (!live) return true;
	// Under the item lock just taken: an upload or a grant committed
	// meanwhile is seen here, one waiting comes after.
	await resealAttachments(tx, e);
	await replaceGrants(
		tx,
		userId,
		vault,
		e.id,
		e.itemKeyVersion!,
		e.grants,
		e.senderKeyId
	);
	for (const h of e.history!) {
		await tx.itemHistory.update({
			where: { itemId_revision: { itemId: e.id, revision: h.revision } },
			data: { data: h.data, itemKeyVersion: h.itemKeyVersion },
		});
	}
	if (e.orgMeta?.dropped) {
		await tx.itemOrgMeta.delete({ where: { itemId: e.id } });
		await record(tx, {
			orgId: vault.ownerOrgId,
			actorUserId: userId,
			action: 'item.orgmeta.drop',
			targetType: 'item',
			targetId: e.id,
			data: { vaultId: vault.id, reason: 'unreadable' },
			request,
		});
	} else if (e.orgMeta) {
		await tx.itemOrgMeta.update({
			where: { itemId: e.id },
			data: {
				data: e.orgMeta.data,
				itemKeyVersion: e.orgMeta.itemKeyVersion,
			},
		});
	}
	return true;
}

/// A live item of a vault the caller may rotate with `need` (404 IT-NF
/// otherwise, also for a tombstone).
async function rotatableItem(userId: string, itemId: string, need: Role) {
	const item = await prisma.item.findUnique({ where: { id: itemId } });
	if (!item || item.purgedAt) throw itemNotFound();
	const access = await asItemNotFound(() =>
		rotatable(userId, item.vaultId, need)
	);
	return { item, vault: access.vault };
}

/// What a client needs to give one item a new key: its grantees with their
/// current keys (`write` on the vault, as for a batch: a writer rotates an
/// item before saving it during a vault rotation) and whether a revoke
/// marked it.
export async function itemInfo(userId: string, itemId: string) {
	const { item, vault } = await rotatableItem(userId, itemId, 'write');
	const recipients = (await itemRecipients(prisma, vault, [itemId])).get(
		itemId
	);
	return {
		revision: item.revision,
		itemKeyVersion: item.itemKeyVersion,
		vaultKeyVersion: item.vaultKeyVersion,
		keyStale: item.keyStale,
		recipients: (recipients ?? []).map(recipientDto),
	};
}

/// A new key for one item only (`manage` on its vault), as after a revoked
/// item grant: the vault key stays. The entry is a rotation entry under the
/// vault's current key (409 RO-VER for another, or while the item still
/// waits for a running vault rotation) with a higher item key version, all
/// attachments (409 RO-ATT) and the grants of exactly its recipients (409
/// RO-SET). 409 S-CF with the item when it changed meanwhile.
export function rotateItemKey(
	userId: string,
	provenKeyId: number,
	itemId: string,
	e: RotationItem
) {
	if (e.id !== itemId) throw invalid('id');
	const request = authRequest.getStore();
	return rotatableItem(userId, itemId, 'manage').then(({ vault }) =>
		asItemNotFound(() =>
			locked(
				userId,
				provenKeyId,
				vault.id,
				'manage',
				async (tx, fresh) => {
					assertNotDataVault(fresh);
					const item = await tx.item.findUnique({
						where: { id: itemId },
						include: {
							history: { select: { revision: true } },
							orgMeta: { select: { revision: true } },
						},
					});
					if (!item || item.purgedAt || item.vaultId !== fresh.id) {
						throw itemNotFound();
					}
					if (
						e.vaultKeyVersion !== fresh.keyVersion ||
						item.vaultKeyVersion !== fresh.keyVersion ||
						(e.itemKeyVersion ?? 0) <= item.itemKeyVersion
					) {
						throw refused(ErrorCodes.ROTATION_VERSION);
					}
					const applied = await applyEntry(
						tx,
						userId,
						fresh,
						e,
						item,
						fresh.keyVersion,
						request
					);
					if (!applied) throw conflict(itemDto(item));
					await record(tx, {
						orgId: fresh.ownerOrgId,
						actorUserId: userId,
						action: 'item.rotate',
						targetType: 'item',
						targetId: itemId,
						data: {
							itemId,
							fromVersion: item.itemKeyVersion,
							toVersion: e.itemKeyVersion,
						},
						request,
					});
					return { revision: e.revision + 1 };
				}
			)
		)
	);
}

/// Every attachment of the item with its metadata under the new item key:
/// 409 RO-ATT with `{ itemId }` unless the entry names exactly the stored
/// attachments (one uploaded or deleted since the client's page; it reads
/// the page again). The files stay as they are.
async function resealAttachments(tx: Tx, e: RotationItem) {
	const stored = await tx.$queryRaw<
		{ id: string }[]
	>`SELECT id FROM Attachment WHERE itemId = ${e.id} FOR UPDATE`;
	const given = new Set(e.attachments?.map((a) => a.id));
	if (
		given.size !== (e.attachments?.length ?? 0) ||
		given.size !== stored.length ||
		!stored.every((a) => given.has(a.id))
	) {
		throw refused(ErrorCodes.ROTATION_ATTACHMENTS, { itemId: e.id });
	}
	for (const a of e.attachments ?? []) {
		await tx.attachment.update({
			where: { id: a.id },
			data: { meta: a.meta, itemKeyVersion: a.itemKeyVersion },
		});
	}
}

/// 400 V-IP unless a live item's entry has its key and data, and a history
/// of exactly the stored revisions, all (and its org meta, unless dropped)
/// under the new item key.
function assertComplete(e: RotationItem, stored: { revision: number }[]) {
	const given = new Set(e.history?.map((h) => h.revision));
	if (
		e.itemKey === undefined ||
		e.itemKeyVersion === undefined ||
		e.data === undefined ||
		!e.history ||
		given.size !== e.history.length ||
		given.size !== stored.length ||
		!stored.every((h) => given.has(h.revision)) ||
		e.history.some((h) => h.itemKeyVersion !== e.itemKeyVersion) ||
		e.attachments?.some((a) => a.itemKeyVersion !== e.itemKeyVersion) ||
		(e.orgMeta &&
			(e.orgMeta.dropped
				? e.orgMeta.data !== undefined
				: e.orgMeta.data === undefined ||
					e.orgMeta.itemKeyVersion !== e.itemKeyVersion))
	) {
		throw invalid(`rotation of ${e.id}`);
	}
}

/// The new grants for exactly the recipients (`manage`), created or replaced:
/// after a takeover, for the recipients without one.
export function fillGrants(
	userId: string,
	provenKeyId: number,
	vaultId: string,
	input: { toVersion: number; grants: RotationGrant[] }
) {
	return locked(userId, provenKeyId, vaultId, 'manage', async (tx, vault) => {
		if (vault.rotatingTo === null || input.toVersion !== vault.rotatingTo) {
			throw refused(ErrorCodes.ROTATION_VERSION);
		}
		assertRecipients(await recipientsOf(tx, vault), input.grants);
		for (const g of input.grants) {
			const grant = {
				vaultId,
				granteeType: g.granteeType,
				granteeId: g.granteeId,
				keyVersion: input.toVersion,
			};
			await tx.vaultGrant.upsert({
				where: { vaultId_granteeType_granteeId_keyVersion: grant },
				create: { ...grant, role: g.role, envelope: g.envelope },
				update: { role: g.role, envelope: g.envelope },
			});
		}
	});
}

/// Ends the rotation (`manage`): only when no live item is left on the old
/// key (409 RO-INC with `remaining`) and every grantee has a grant of the new
/// version (409 RO-SET). The old grants go; tombstones move along.
export function complete(
	userId: string,
	provenKeyId: number,
	vaultId: string,
	toVersion: number
) {
	const request = authRequest.getStore();
	return locked(userId, provenKeyId, vaultId, 'manage', async (tx, vault) => {
		if (vault.rotatingTo === null || toVersion !== vault.rotatingTo) {
			throw refused(ErrorCodes.ROTATION_VERSION);
		}
		const left = await remaining(tx, vaultId, toVersion);
		if (left > 0) {
			throw refused(ErrorCodes.ROTATION_INCOMPLETE, { remaining: left });
		}
		const grants = await tx.vaultGrant.findMany({
			where: await grantsToRotate(tx, vault),
		});
		const key = (g: { granteeType: string; granteeId: string }) =>
			`${g.granteeType}:${g.granteeId}`;
		const current = new Set(
			grants.filter((g) => g.keyVersion === toVersion).map(key)
		);
		if (grants.some((g) => !current.has(key(g)))) {
			throw refused(ErrorCodes.ROTATION_SET);
		}
		await tx.item.updateMany({
			where: { vaultId, purgedAt: { not: null } },
			data: { vaultKeyVersion: toVersion },
		});
		await tx.vaultGrant.deleteMany({
			where: { vaultId, keyVersion: { lt: toVersion } },
		});
		await tx.vault.update({
			where: { id: vaultId },
			data: {
				rotatingTo: null,
				rotationBy: null,
				rotationHeartbeatAt: null,
				rotationLink: null,
				rotatedAt: new Date(),
			},
		});
		await record(tx, {
			orgId: vault.ownerOrgId,
			actorUserId: userId,
			action: 'vault.rotate',
			targetType: 'vault',
			targetId: vaultId,
			data: { vaultId, fromVersion: toVersion - 1, toVersion },
			request,
		});
	});
}

/// The items still to rotate (`write`, like a batch), by id after `after`:
/// on an older vault key, or with history on another item key. Each comes
/// with its whole history and its org meta (or null); a page holds at most
/// 50 items and `PAGE_BYTES`. `next` is the id to continue after, null on
/// the last page. An org meta is always on its item's key version (both
/// writes check it under the lock of a rotation), so it never makes an item
/// pending. The attachments come with their metadata (to be re-sealed, see
/// `resealAttachments`).
export async function pendingItems(
	userId: string,
	vaultId: string,
	limit: number,
	after = ''
) {
	const { vault } = await rotatable(userId, vaultId, 'write');
	const { toVersion } = versions(vault);
	const rows = await prisma.$queryRaw<{ id: string; size: bigint }[]>`
		SELECT i.id, LENGTH(i.data) + COALESCE((
			SELECT SUM(LENGTH(h.data)) FROM ItemHistory h WHERE h.itemId = i.id
		), 0) + COALESCE((
			SELECT SUM(LENGTH(a.meta)) FROM Attachment a WHERE a.itemId = i.id
		), 0) AS size
		FROM Item i
		WHERE i.vaultId = ${vaultId} AND i.purgedAt IS NULL AND i.id > ${after}
		AND (i.vaultKeyVersion < ${toVersion} OR EXISTS (
			SELECT 1 FROM ItemHistory h
			WHERE h.itemId = i.id AND h.itemKeyVersion <> i.itemKeyVersion))
		ORDER BY i.id LIMIT ${limit + 1}`;
	let bytes = 0;
	const page = rows.slice(0, limit).filter((r, i) => {
		bytes += Number(r.size);
		return i === 0 || bytes <= PAGE_BYTES;
	});
	const items = await prisma.item.findMany({
		where: { id: { in: page.map((r) => r.id) } },
		orderBy: { id: 'asc' },
		include: {
			history: { orderBy: { revision: 'asc' } },
			orgMeta: true,
			attachments: { orderBy: { createdAt: 'asc' } },
		},
	});
	const grants = await itemRecipients(
		prisma,
		vault,
		items.map((i) => i.id)
	);
	return {
		items: items.map((i) => ({
			id: i.id,
			revision: i.revision,
			itemKey: i.itemKey,
			itemKeyVersion: i.itemKeyVersion,
			vaultKeyVersion: i.vaultKeyVersion,
			schemaVersion: i.schemaVersion,
			data: i.data,
			history: i.history.map((h) => ({
				revision: h.revision,
				itemKeyVersion: h.itemKeyVersion,
				schemaVersion: h.schemaVersion,
				data: h.data,
			})),
			orgMeta: i.orgMeta && {
				data: i.orgMeta.data,
				itemKeyVersion: i.orgMeta.itemKeyVersion,
				revision: i.orgMeta.revision,
			},
			attachments: i.attachments.map((a) => ({
				id: a.id,
				meta: a.meta,
				itemKeyVersion: a.itemKeyVersion,
			})),
			// The item's grantees with their current keys (`replaceGrants`).
			grants: (grants.get(i.id) ?? []).map(recipientDto),
		})),
		next: page.length < rows.length ? page.at(-1)!.id : null,
	};
}
