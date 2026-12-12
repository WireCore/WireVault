import { createHash } from 'node:crypto';
import prisma from 'database';
import { SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { sendOrgKeyGrantedMail } from 'lib/mails';
import { authRequest, record } from 'services/AuditService';
import { isManager } from 'services/OrgService';
import { assertOrgKeyId } from 'services/TeamKeyService';
import { requireAccess } from 'services/VaultService';
import { assertNotExpired, notExpired } from 'services/WireCloudPlanService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError, toBase64 } from 'utils/http';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type Request = {
	id: string;
	orgId: string;
	kind: string;
	memberId: string;
	vaultId: string;
	teamId: string;
	keyId: number;
};
type Caller = { id: string; userId: string; role: string };

/// As in the core: the first 16 bytes of
/// SHA-256("wirevault/fingerprint/v1" || 0x00 || public key), hex in groups of 4.
export function fingerprint(publicKey: Uint8Array): string {
	const hex = createHash('sha256')
		.update('wirevault/fingerprint/v1\0')
		.update(publicKey)
		.digest('hex')
		.slice(0, 32);
	return hex.match(/.{4}/g)!.join(' ');
}

/// 'forbidden' when `caller` cannot fulfil the request, 'gone' when it no
/// longer holds (other role, member or key gone, left the team, other team key,
/// policy off, vault gone, grant already there), 'wait' while the member's
/// membership key is stale (a departed org key holder could open it; its
/// rotation makes the request anew), otherwise what the wrap needs.
async function assess(tx: Tx, req: Request, caller: Caller) {
	const orgKey = await tx.orgKey.findUnique({ where: { orgId: req.orgId } });
	if (!orgKey) return 'forbidden';
	const holdsOrgKey =
		isManager(caller.role) &&
		(await tx.orgKeyGrant.count({
			where: { memberId: caller.id, keyId: orgKey.keyId },
		})) > 0;
	if (req.kind === 'org_key') {
		if (!holdsOrgKey) return 'forbidden';
		const member = await tx.member.findFirst({
			where: {
				id: req.memberId,
				organizationId: req.orgId,
				dormantAt: null,
			},
			include: {
				user: { select: { name: true } },
				membershipKey: true,
				orgKeyGrants: { where: { keyId: orgKey.keyId } },
			},
		});
		if (
			!member?.membershipKey ||
			!isManager(member.role) ||
			member.orgKeyGrants.length > 0 ||
			req.keyId !== orgKey.keyId
		) {
			return 'gone';
		}
		if (member.membershipKey.stale) return 'wait';
		return {
			kind: 'org_key' as const,
			orgKey,
			member,
			membershipKey: member.membershipKey,
		};
	}
	if (req.kind === 'vault_org') {
		// Whoever manages the vault by any path (member, team or org grant)
		// can open its key.
		const manages = await requireAccess(
			caller.userId,
			req.vaultId,
			'manage',
			tx
		).then(
			() => true,
			() => false
		);
		if (!manages) return 'forbidden';
		const orgGrant =
			(await tx.vaultGrant.count({
				where: {
					vaultId: req.vaultId,
					granteeType: 'org',
					granteeId: req.orgId,
					state: 'active',
				},
			})) > 0;
		const vault = await tx.vault.findFirst({
			where: { id: req.vaultId, ownerOrgId: req.orgId },
		});
		if (!vault || !orgKey.adminsSeeAllVaults || orgGrant) return 'gone';
		return { kind: 'vault_org' as const, orgKey, vault };
	}
	if (req.kind === 'team_key' || req.kind === 'team_org') {
		// Whoever can open the current team key: a team member or manager
		// with their own wrap, or a manager with the org key through the
		// org wrap while D36 is on.
		const teamKey = await tx.teamKey.findFirst({
			where: {
				teamId: req.teamId,
				team: { organizationId: req.orgId, dormantAt: null },
			},
		});
		if (!teamKey) return 'forbidden';
		const wraps = await tx.teamKeyGrant.findMany({
			where: {
				teamId: req.teamId,
				keyId: teamKey.keyId,
				OR: [
					{ granteeType: 'member', granteeId: caller.id },
					{ granteeType: 'org', granteeId: req.orgId },
				],
			},
		});
		const orgWrap = wraps.some((w) => w.granteeType === 'org');
		const own =
			wraps.some((w) => w.granteeType === 'member') &&
			(isManager(caller.role) ||
				(await tx.teamMember.count({
					where: { teamId: req.teamId, userId: caller.userId },
				})) > 0);
		if (!own && !(holdsOrgKey && orgKey.adminsSeeAllVaults && orgWrap)) {
			return 'forbidden';
		}
		if (req.keyId !== teamKey.keyId) return 'gone';
		if (req.kind === 'team_org') {
			if (!orgKey.adminsSeeAllVaults || orgWrap) return 'gone';
			return { kind: 'team_org' as const, orgKey, teamKey };
		}
		const member = await tx.member.findFirst({
			where: {
				id: req.memberId,
				organizationId: req.orgId,
				dormantAt: null,
			},
			include: {
				user: { select: { name: true } },
				membershipKey: true,
			},
		});
		if (
			!member?.membershipKey ||
			(await tx.teamMember.count({
				where: { teamId: req.teamId, userId: member.userId },
			})) === 0 ||
			(await tx.teamKeyGrant.count({
				where: {
					teamId: req.teamId,
					granteeType: 'member',
					granteeId: member.id,
					keyId: teamKey.keyId,
				},
			})) > 0
		) {
			return 'gone';
		}
		if (member.membershipKey.stale) return 'wait';
		return {
			kind: 'team_key' as const,
			orgKey,
			teamKey,
			member,
			membershipKey: member.membershipKey,
		};
	}
	return 'forbidden';
}

/// The requests the caller can fulfil, across all their organisations.
// shortcut: a few queries per open request; batch them if organisations grow
// to hundreds of open requests.
export async function listForUser(userId: string) {
	const memberships = await prisma.member.findMany({
		where: { userId, dormantAt: null, ...notExpired() },
	});
	const result = [];
	for (const caller of memberships) {
		const requests = await prisma.keyRequest.findMany({
			where: { orgId: caller.organizationId },
			orderBy: { createdAt: 'asc' },
		});
		for (const req of requests) {
			const found = await assess(prisma, req, caller);
			if (typeof found === 'string') continue;
			result.push({
				id: req.id,
				orgId: req.orgId,
				kind: req.kind,
				keyId: req.keyId,
				...((found.kind === 'org_key' || found.kind === 'team_key') && {
					member: {
						memberId: found.member.id,
						userId: found.member.userId,
						name: found.member.user.name,
						key: {
							keyId: found.membershipKey.keyId,
							publicKey: toBase64(found.membershipKey.publicKey),
						},
					},
				}),
				...(found.kind === 'vault_org' && {
					vault: {
						id: found.vault.id,
						keyVersion: found.vault.keyVersion,
					},
				}),
				...((found.kind === 'team_key' ||
					found.kind === 'team_org') && {
					team: {
						id: found.teamKey.teamId,
						keyId: found.teamKey.keyId,
						publicKey: toBase64(found.teamKey.publicKey),
					},
				}),
				org: {
					keyId: found.orgKey.keyId,
					publicKey: toBase64(found.orgKey.publicKey),
				},
			});
		}
	}
	return result;
}

/// Stores the wrap a request asked for. The request row is locked first, and
/// for `org_key` and `team_key` the member row too: a role change or removal
/// either waits for this commit (and then deletes the new grant) or is seen
/// here (409 KR-GONE, the request is deleted). A wrap to the org key
/// (`vault_org`, `team_org`) names the org key id it was made for (400 V-IP
/// without, 409 RO-VER for an older key); `team_org` waits while the org key
/// is stale, `org_key` and `team_key` while the member's membership key is
/// (409 RO-ORD).
export async function fulfil(
	userId: string,
	id: string,
	envelope: string,
	orgKeyId?: number
) {
	const request = authRequest.getStore();
	const outcome = await prisma.$transaction(async (tx) => {
		const [req] = await tx.$queryRaw<Request[]>`
			SELECT id, orgId, kind, memberId, vaultId, teamId, keyId FROM KeyRequest
			WHERE id = ${id} FOR UPDATE`;
		if (!req) return 'forbidden';
		if (req.kind === 'org_key' || req.kind === 'team_key') {
			await tx.$queryRaw`SELECT id FROM Member WHERE id = ${req.memberId} FOR UPDATE`;
		}
		// Plain reads only after the locks: their snapshot starts here.
		const caller = await tx.member.findUnique({
			where: {
				organizationId_userId: { organizationId: req.orgId, userId },
			},
		});
		if (!caller || caller.dormantAt) return 'forbidden';
		await assertNotExpired(tx, req.orgId);
		const found = await assess(tx, req, caller);
		if (found === 'forbidden') return found;
		if (found === 'wait')
			throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
		// A data vault never takes an org grant.
		if (
			found !== 'gone' &&
			found.kind === 'vault_org' &&
			found.vault.dataFor
		) {
			throw new HttpError(403, ErrorCodes.DATA_VAULT_OP);
		}
		if (
			found !== 'gone' &&
			found.kind !== 'org_key' &&
			found.kind !== 'team_key'
		) {
			assertOrgKeyId(orgKeyId, found.orgKey.keyId);
		}
		// A team key wrapped to a stale org key stays open to whoever lost
		// it: only after the org key rotated.
		if (
			found !== 'gone' &&
			found.kind === 'team_org' &&
			found.orgKey.stale
		) {
			throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
		}
		await tx.keyRequest.delete({ where: { id } });
		if (found === 'gone') return found;
		if (found.kind === 'org_key') {
			await tx.orgKeyGrant.create({
				data: {
					orgId: req.orgId,
					memberId: found.member.id,
					keyId: found.orgKey.keyId,
					envelope,
				},
			});
			await record(tx, {
				orgId: req.orgId,
				actorUserId: userId,
				action: 'orgkey.grant',
				targetType: 'member',
				targetId: found.member.id,
				data: { keyId: found.orgKey.keyId },
				request,
			});
		} else if (found.kind === 'team_key' || found.kind === 'team_org') {
			const toMember = found.kind === 'team_key';
			await tx.teamKeyGrant.create({
				data: {
					teamId: req.teamId,
					granteeType: toMember ? 'member' : 'org',
					granteeId: toMember ? found.member.id : req.orgId,
					keyId: found.teamKey.keyId,
					envelope,
				},
			});
			await record(tx, {
				orgId: req.orgId,
				actorUserId: userId,
				action: 'teamkey.grant',
				targetType: toMember ? 'member' : 'team',
				targetId: toMember ? found.member.id : req.teamId,
				data: {
					teamId: req.teamId,
					granteeType: toMember ? 'member' : 'org',
					keyId: found.teamKey.keyId,
				},
				request,
			});
		} else {
			await tx.vaultGrant.create({
				data: {
					vaultId: found.vault.id,
					granteeType: 'org',
					granteeId: req.orgId,
					role: 'manage',
					keyVersion: found.vault.keyVersion,
					envelope,
				},
			});
		}
		await record(tx, {
			orgId: req.orgId,
			actorUserId: userId,
			action: 'keyrequest.fulfill',
			targetType: 'keyrequest',
			targetId: req.id,
			data: {
				kind: req.kind,
				...(req.memberId && { memberId: req.memberId }),
				...(req.vaultId && { vaultId: req.vaultId }),
				...(req.teamId && { teamId: req.teamId }),
			},
			request,
		});
		return { ...found, caller };
	});
	if (outcome === 'forbidden') {
		throw new HttpError(404, ErrorCodes.KEY_REQUEST_NOT_FOUND);
	}
	if (outcome === 'gone')
		throw new HttpError(409, ErrorCodes.KEY_REQUEST_GONE);
	if (outcome.kind === 'org_key') {
		await mailAdmins(outcome.orgKey.orgId, outcome.caller.id, {
			member: outcome.member.user.name,
			fingerprint: fingerprint(outcome.membershipKey.publicKey),
		});
	}
}

/// D38: every owner and admin but the one who granted hears of a new holder
/// of the org key. Without SMTP the audit log is all there is.
async function mailAdmins(
	orgId: string,
	granterMemberId: string,
	data: { member: string; fingerprint: string }
) {
	if (!SMTP_HOST) return;
	const org = await prisma.organization.findUnique({
		where: { id: orgId },
		include: {
			members: { where: { dormantAt: null }, include: { user: true } },
		},
	});
	// Deleted since the commit: the grant went with it, nobody to tell.
	if (!org) return;
	const granter = org.members.find((m) => m.id === granterMemberId);
	for (const m of org.members) {
		if (m.id === granterMemberId || !isManager(m.role)) continue;
		await sendOrgKeyGrantedMail(
			m.user.email,
			toLocale(m.user.locale) ?? 'en',
			{
				...data,
				organisation: org.name,
				granter: granter?.user.name ?? '',
			}
		);
	}
}
