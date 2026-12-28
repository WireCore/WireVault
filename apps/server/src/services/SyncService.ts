import prisma from 'database';
import { isWireCloud } from 'globals';
import { parseLimits } from 'lib/wirecloud';
import { activeManager, isManager, managed } from 'services/OrgService';
import { ensureAllMembersTeam } from 'services/TeamService';
import { notExpired, readOnlyUntil } from 'services/WireCloudPlanService';
import {
	attachmentDto,
	folderDto,
	itemDto,
	metaDto,
	orgMetaDto,
} from 'utils/dto';
import { toBase64 } from 'utils/http';
import { grantsFor } from './ItemService';
import { listForUser, lockOrg } from './VaultService';

/// Everything the user can see, tombstones included, in the wire shapes.
export async function sync(userId: string) {
	const vaults = await listForUser(userId);
	const vaultIds = vaults.map((v) => v.id);
	const [items, folders, metas, orgMetas, orgs, user] = await Promise.all([
		prisma.item.findMany({
			where: { vaultId: { in: vaultIds } },
			include: { attachments: { orderBy: { createdAt: 'asc' } } },
		}),
		prisma.folder.findMany({ where: { userId } }),
		prisma.itemUserMeta.findMany({
			where: { userId, item: { vaultId: { in: vaultIds } } },
		}),
		prisma.itemOrgMeta.findMany({
			where: { item: { vaultId: { in: vaultIds } } },
		}),
		listOrgs(userId),
		prisma.user.findUnique({
			where: { id: userId },
			select: { image: true },
		}),
	]);
	const shared = await sharedWith(userId, new Set(vaultIds));
	return {
		vaults,
		items: items.map((i) => ({
			...itemDto(i),
			attachments: i.attachments.map(attachmentDto),
		})),
		folders: folders.map(folderDto),
		metas: metas.map(metaDto),
		orgMetas: orgMetas.map(orgMetaDto),
		shared,
		orgs,
		// The account's picture, for apps without a better-auth session.
		image: user?.image ?? null,
		...(isWireCloud() && { wirecloud: await wirecloudState(userId) }),
	};
}

/// The items shared with the caller through item grants ("shared with me"),
/// but those of `vaults` they see anyway: each with its attachments, the
/// best role of its grants, its vault's org and the grants themselves (the
/// item key wrapped to the caller's key, a team's or their membership's,
/// with who wrapped it from which key).
async function sharedWith(userId: string, vaults: Set<string>) {
	const grants = (await grantsFor(userId)).filter(
		(g) => !vaults.has(g.item.vaultId)
	);
	if (!grants.length) return [];
	const byItem = new Map<string, typeof grants>();
	for (const g of grants) {
		byItem.set(g.itemId, [...(byItem.get(g.itemId) ?? []), g]);
	}
	const attachments = new Map<string, ReturnType<typeof attachmentDto>[]>();
	for (const a of await prisma.attachment.findMany({
		where: { itemId: { in: [...byItem.keys()] } },
		orderBy: { createdAt: 'asc' },
	})) {
		attachments.set(a.itemId, [
			...(attachments.get(a.itemId) ?? []),
			attachmentDto(a),
		]);
	}
	return [...byItem.values()].map((list) => {
		const { item } = list[0];
		return {
			...itemDto(item),
			// Whether someone else's grant was revoked is the managers'
			// business (left out of the JSON).
			keyStale: undefined,
			attachments: attachments.get(item.id) ?? [],
			orgId: item.vault.ownerOrgId,
			role: list.some((g) => g.role === 'write') ? 'write' : 'read',
			grants: list.map((g) => ({
				id: g.id,
				granteeType: g.granteeType,
				granteeId: g.granteeId,
				granteeKeyId: g.granteeKeyId,
				role: g.role,
				keyVersion: g.keyVersion,
				envelope: g.envelope,
				senderType: g.senderType,
				senderKeyId: g.senderKeyId,
				createdBy: g.createdBy,
			})),
		};
	});
}

/// `wirecloud` mode: the suspension and limits of the private area, and the
/// organisations whose `members` limit kept the user out.
async function wirecloudState(userId: string) {
	const [own, refused] = await Promise.all([
		prisma.wcPlan.findUnique({ where: { userId } }),
		prisma.wcSeatRefusal.findMany({
			where: { userId },
			include: { org: { select: { name: true } } },
			orderBy: { at: 'asc' },
		}),
	]);
	return {
		privateSuspended: Boolean(own?.suspendedAt),
		privateLimits: parseLimits(own?.limits),
		refusedOrgs: refused.map((r) => ({ orgId: r.orgId, name: r.org.name })),
	};
}

/// `wirecloud` mode: for an organisation from WireCloud its suspension and
/// limits, and while suspended until when it stays readable.
async function orgState(orgId: string) {
	if (!isWireCloud() || !(await managed(orgId))) return undefined;
	const plan = await prisma.wcPlan.findUnique({ where: { orgId } });
	return {
		wirecloud: {
			managed: true as const,
			suspended: Boolean(plan?.suspendedAt),
			limits: parseLimits(plan?.limits),
		},
		...(plan?.suspendedAt && {
			readOnlyUntil: readOnlyUntil(plan.suspendedAt).toISOString(),
		}),
	};
}

/// The user's organisations with what their client needs for the keys: the
/// org key (its private half only for owners and admins who hold it), their
/// own membership key, the teams and how many key requests wait (for owners
/// and admins all, for the others the `team_key` requests of the teams whose
/// key they hold). An organisation from before teams gets its all-members
/// team at the first sync of an owner or admin.
async function listOrgs(userId: string) {
	const members = await prisma.member.findMany({
		where: { userId, dormantAt: null, ...notExpired() },
		include: {
			organization: { include: { orgKey: true } },
			membershipKey: true,
			orgKeyGrants: true,
		},
		orderBy: { createdAt: 'asc' },
	});
	return Promise.all(
		members.map(async (m) => {
			const org = m.organization;
			const key = org.orgKey;
			const manager = isManager(m.role);
			const grant =
				manager && key
					? m.orgKeyGrants.find((g) => g.keyId === key.keyId)
					: undefined;
			if (
				manager &&
				key &&
				!(await prisma.team.findFirst({
					where: { organizationId: org.id, kind: 'all' },
				}))
			) {
				await prisma.$transaction(async (tx) => {
					await lockOrg(tx, org.id);
					await ensureAllMembersTeam(tx, org.id, userId);
				});
			}
			const state = await orgState(org.id);
			const wirecloud = state?.wirecloud;
			const teams = await listTeams(
				org.id,
				m,
				manager,
				Boolean(grant && key?.adminsSeeAllVaults),
				isWireCloud() ? Boolean(wirecloud) : undefined
			);
			// What a plain member can fulfil: the requests of their teams
			// whose key they hold.
			const held = teams.filter((t) => t.key?.grant).map((t) => t.id);
			return {
				id: org.id,
				name: org.name,
				slug: org.slug,
				role: m.role,
				// Without keys there is no row yet; D36 starts on.
				policy: {
					adminsSeeAllVaults: key?.adminsSeeAllVaults ?? true,
					recoveryEnabled: key?.recoveryEnabled ?? false,
					exportAllowed: key?.exportAllowed ?? true,
				},
				orgKey: key && {
					keyId: key.keyId,
					publicKey: toBase64(key.publicKey),
					stale: key.stale,
					grant: grant ? { envelope: grant.envelope } : null,
				},
				membership: {
					memberId: m.id,
					key: m.membershipKey && {
						keyId: m.membershipKey.keyId,
						publicKey: toBase64(m.membershipKey.publicKey),
						privateWrap: m.membershipKey.privateWrap,
						// A wrap to the current org key, without the wrap: the
						// own client never opens it.
						recovery:
							m.membershipKey.recoveryWrap !== null &&
							m.membershipKey.recoveryOrgKeyId === key?.keyId
								? { orgKeyId: key.keyId }
								: null,
						stale: m.membershipKey.stale,
					},
				},
				teams,
				// For owners and admins of an organisation from WireCloud:
				// false while nobody who may use it holds the current org key.
				...(manager &&
					(await managed(org.id)) && {
						keyHeldByActive:
							!key ||
							(await prisma.orgKeyGrant.count({
								where: {
									orgId: org.id,
									keyId: key.keyId,
									member: activeManager,
								},
							})) > 0,
					}),
				...state,
				pendingKeyRequests: await prisma.keyRequest.count({
					where: {
						orgId: org.id,
						...(!manager && {
							kind: { in: ['team_key', 'team_org'] },
							teamId: { in: held },
						}),
					},
				}),
			};
		})
	);
}

/// The organisation's teams for the member `m`: their own wrap of each team
/// key (only in their teams, or for a manager) and, for a manager with the org
/// key under D36 (`viaOrg`), the org wrap. `wirecloud` mode: `managed`, whether
/// WireCloud manages the teams (403 WC-MG).
async function listTeams(
	orgId: string,
	m: { id: string; userId: string },
	manager: boolean,
	viaOrg: boolean,
	fromWireCloud?: boolean
) {
	const teams = await prisma.team.findMany({
		where: { organizationId: orgId, dormantAt: null },
		include: {
			key: true,
			members: { where: { userId: m.userId }, select: { id: true } },
			keyGrants: {
				where: {
					OR: [
						{ granteeType: 'member', granteeId: m.id },
						...(viaOrg
							? [{ granteeType: 'org', granteeId: orgId }]
							: []),
					],
				},
			},
		},
		orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
	});
	return teams.map((t) => {
		const wrap = (type: string) => {
			const found = t.keyGrants.find(
				(g) => g.granteeType === type && g.keyId === t.key?.keyId
			);
			return found ? { envelope: found.envelope } : null;
		};
		const isMember = t.members.length > 0;
		return {
			id: t.id,
			name: t.name,
			kind: t.kind,
			isMember,
			...(fromWireCloud !== undefined && { managed: fromWireCloud }),
			key: t.key && {
				keyId: t.key.keyId,
				publicKey: toBase64(t.key.publicKey),
				stale: t.key.stale,
				grant: isMember || manager ? wrap('member') : null,
				orgGrant: wrap('org'),
			},
		};
	});
}
