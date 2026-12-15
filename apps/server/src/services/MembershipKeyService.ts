import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { assertSet, lockProvenKey } from 'services/KeyService';
import { requestOrgKey, requireMember } from 'services/OrgService';
import { requestTeamKeysFor } from 'services/TeamKeyService';
import { DORMANT_WRAP } from 'services/TeamService';
import { memberGrants } from 'services/ItemGrantService';
import { exposeItems, lockOrg } from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError } from 'utils/http';

type VaultWrap = { vaultId: string; keyVersion: number; envelope: string };
type TeamWrap = { teamId: string; keyId: number; envelope: string };
type OrgWrap = { keyId: number; envelope: string };

/// The caller's membership key wrapped to the current org key
/// (`wirevault/membership-recovery/v1`), replacing an older recovery wrap.
/// 409 RC-OFF while recovery is off, M-NK without a membership key, RO-VER
/// for another org key id, RO-ORD while the org key is stale (a departed
/// holder could open the wrap).
export async function setRecoveryWrap(
	userId: string,
	orgId: string,
	input: { orgKeyId: number; envelope: string }
) {
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		const member = await requireMember(userId, orgId, false, tx);
		const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
		if (!orgKey?.recoveryEnabled) {
			throw new HttpError(409, ErrorCodes.RECOVERY_OFF);
		}
		const key = await tx.membershipKey.findUnique({
			where: { memberId: member.id },
		});
		if (!key) throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
		if (input.orgKeyId !== orgKey.keyId) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		if (orgKey.stale) throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
		await tx.membershipKey.update({
			where: { memberId: member.id },
			data: {
				recoveryWrap: input.envelope,
				recoveryOrgKeyId: input.orgKeyId,
			},
		});
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'member.recovery.wrap',
			targetType: 'member',
			targetId: member.id,
			data: { orgKeyId: input.orgKeyId },
			request,
		});
	});
}

/// Every envelope wrapped to the caller's membership key: member grants of
/// org vaults (all key versions, also while a vault rotates), team key
/// grants and org key grants. Exactly what `rotate` re-wraps.
export async function getEnvelopes(userId: string, orgId: string) {
	const member = await requireMember(userId, orgId);
	// One read transaction: one snapshot of all three.
	const [vaultGrants, teamKeyGrants, orgKeyGrants] =
		await prisma.$transaction([
			prisma.vaultGrant.findMany({
				where: { granteeType: 'member', granteeId: member.id },
				select: { vaultId: true, keyVersion: true, envelope: true },
				orderBy: [{ vaultId: 'asc' }, { keyVersion: 'asc' }],
			}),
			prisma.teamKeyGrant.findMany({
				where: { granteeType: 'member', granteeId: member.id },
				select: { teamId: true, keyId: true, envelope: true },
				orderBy: [{ teamId: 'asc' }, { keyId: 'asc' }],
			}),
			prisma.orgKeyGrant.findMany({
				where: { memberId: member.id },
				select: { keyId: true, envelope: true },
				orderBy: { keyId: 'asc' },
			}),
		]);
	return { vaultGrants, teamKeyGrants, orgKeyGrants };
}

/// Vault grants of a rotation too large for one request, re-wrapped to the
/// new public key `publicKey` of the next membership key `keyId` (409 M-VER;
/// M-NK without one) and sent ahead of it in pages: each must be one of the
/// caller's member grants, once (409 K-SET). Rows sent ahead for another new
/// key (an earlier try) go; `rotate` to this key counts the rest.
export async function stageVaultGrants(
	userId: string,
	provenKeyId: number,
	orgId: string,
	input: { keyId: number; publicKey: string; vaultGrants: VaultWrap[] }
) {
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	await prisma.$transaction(
		async (tx) => {
			await lockProvenKey(tx, userId, provenKeyId, false);
			await lockOrg(tx, orgId);
			const member = await requireMember(userId, orgId, false, tx);
			const key = await tx.membershipKey.findUnique({
				where: { memberId: member.id },
			});
			if (!key) throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
			if (input.keyId !== key.keyId + 1) {
				throw new HttpError(409, ErrorCodes.MEMBER_KEY_VERSION);
			}
			const grantKey = (g: { vaultId: string; keyVersion: number }) =>
				`${g.vaultId}:${g.keyVersion}`;
			const own = new Set(
				(
					await tx.vaultGrant.findMany({
						where: {
							granteeType: 'member',
							granteeId: member.id,
							vaultId: {
								in: input.vaultGrants.map((g) => g.vaultId),
							},
						},
						select: { vaultId: true, keyVersion: true },
					})
				).map(grantKey)
			);
			const given = input.vaultGrants.map(grantKey);
			if (
				new Set(given).size !== given.length ||
				given.some((k) => !own.has(k))
			) {
				throw new HttpError(409, ErrorCodes.KEY_SET);
			}
			await tx.membershipRewrap.deleteMany({
				where: { memberId: member.id, NOT: { publicKey } },
			});
			// The same page again (a lost answer) is the same rewrap.
			await tx.membershipRewrap.createMany({
				data: input.vaultGrants.map((g) => ({
					memberId: member.id,
					publicKey,
					...g,
				})),
				skipDuplicates: true,
			});
		},
		{ timeout: 60_000 }
	);
}

/// A new membership key `keyId` (the current one + 1, 409 M-VER; M-NK
/// without one) with its private half wrapped to the proven account key (403
/// K-PR) and every envelope of `getEnvelopes` re-wrapped (409 K-SET unless
/// exactly all, together with what `stageVaultGrants` sent ahead for
/// `publicKey`). With recovery on, `recovery` must wrap it to the current
/// org key (409 RO-VER); while that is stale there is none (409 RO-ORD: a
/// departed holder could open it; the client wraps it after the rekey), with
/// recovery off neither (409 RC-OFF). Rotating a stale key marks every vault
/// with a member grant to it `keyStale` (no exposure). Clears `stale`. The
/// member's recovery requests go (made for the old key); the `org_key` and
/// `team_key` requests are made anew, so that no wrap for the old key is
/// accepted.
export async function rotate(
	userId: string,
	provenKeyId: number,
	orgId: string,
	input: {
		keyId: number;
		publicKey: string;
		privateWrap: string;
		recovery: { orgKeyId: number; envelope: string } | null;
		vaultGrants: VaultWrap[];
		teamKeyGrants: TeamWrap[];
		orgKeyGrants: OrgWrap[];
	}
) {
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	const request = authRequest.getStore();
	await prisma.$transaction(
		async (tx) => {
			await lockProvenKey(tx, userId, provenKeyId, false);
			await lockOrg(tx, orgId);
			const member = await requireMember(userId, orgId, false, tx);
			// Before the grants are read: a fulfilment holding one commits
			// first (its grant is then in the set) or finds it gone.
			await tx.keyRequest.deleteMany({
				where: {
					orgId,
					memberId: member.id,
					kind: { in: ['org_key', 'team_key'] },
				},
			});
			// Locking reads: no grant to the old key can appear between the
			// check and the commit.
			const vaultGrants = await tx.$queryRaw<
				{ vaultId: string; keyVersion: number }[]
			>`
				SELECT vaultId, keyVersion FROM VaultGrant
				WHERE granteeType = 'member' AND granteeId = ${member.id} FOR UPDATE`;
			const teamKeyGrants = await tx.$queryRaw<
				{ teamId: string; keyId: number }[]
			>`
				SELECT teamId, keyId FROM TeamKeyGrant
				WHERE granteeType = 'member' AND granteeId = ${member.id} FOR UPDATE`;
			const orgKeyGrants = await tx.$queryRaw<{ keyId: number }[]>`
				SELECT keyId FROM OrgKeyGrant WHERE memberId = ${member.id} FOR UPDATE`;
			const key = await tx.membershipKey.findUnique({
				where: { memberId: member.id },
			});
			if (!key) throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
			if (input.keyId !== key.keyId + 1) {
				throw new HttpError(409, ErrorCodes.MEMBER_KEY_VERSION);
			}
			const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
			if (orgKey?.recoveryEnabled && !orgKey.stale) {
				if (input.recovery?.orgKeyId !== orgKey.keyId) {
					throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
				}
			} else if (input.recovery) {
				// A departed holder of the stale org key could open the wrap.
				throw new HttpError(
					409,
					orgKey?.recoveryEnabled
						? ErrorCodes.ROTATION_ORDER
						: ErrorCodes.RECOVERY_OFF
				);
			}
			const vaultKey = (g: { vaultId: string; keyVersion: number }) =>
				`${g.vaultId}:${g.keyVersion}`;
			const teamKey = (g: { teamId: string; keyId: number }) =>
				`${g.teamId}:${g.keyId}`;
			const rewraps = [
				...(await tx.membershipRewrap.findMany({
					where: { memberId: member.id, publicKey },
					select: { vaultId: true, keyVersion: true, envelope: true },
				})),
				...input.vaultGrants,
			];
			assertSet(vaultGrants.map(vaultKey), rewraps.map(vaultKey));
			assertSet(
				teamKeyGrants.map(teamKey),
				input.teamKeyGrants.map(teamKey)
			);
			assertSet(
				orgKeyGrants.map((g) => String(g.keyId)),
				input.orgKeyGrants.map((g) => String(g.keyId))
			);

			await tx.membershipKey.update({
				where: { memberId: member.id },
				data: {
					keyId: input.keyId,
					publicKey,
					privateWrap: input.privateWrap,
					createdAt: new Date(),
					recoveryWrap: input.recovery?.envelope ?? null,
					recoveryOrgKeyId: input.recovery?.orgKeyId ?? null,
					stale: false,
				},
			});
			// Vault keys wrapped to the stale key (also by a rotation since
			// it went stale) are open to whoever could read it: one more
			// rotation round.
			if (key.stale) {
				await tx.vault.updateMany({
					where: {
						grants: {
							some: {
								granteeType: 'member',
								granteeId: member.id,
							},
						},
					},
					data: { keyStale: true },
				});
			}
			// Item grants to the old key or wrapped from it no longer open
			// (a recipient checks the sender's current key): new item keys.
			await exposeItems(tx, memberGrants(member));
			for (const g of rewraps) {
				await tx.vaultGrant.updateMany({
					where: {
						vaultId: g.vaultId,
						keyVersion: g.keyVersion,
						granteeType: 'member',
						granteeId: member.id,
					},
					data: { envelope: g.envelope },
				});
			}
			for (const g of input.teamKeyGrants) {
				await tx.teamKeyGrant.updateMany({
					where: {
						teamId: g.teamId,
						keyId: g.keyId,
						granteeType: 'member',
						granteeId: member.id,
					},
					data: { envelope: g.envelope },
				});
			}
			for (const g of input.orgKeyGrants) {
				await tx.orgKeyGrant.updateMany({
					where: { orgId, memberId: member.id, keyId: g.keyId },
					data: { envelope: g.envelope },
				});
			}
			await tx.membershipRewrap.deleteMany({
				where: { memberId: member.id },
			});
			await tx.recoveryRequest.deleteMany({
				where: { memberId: member.id },
			});
			// Dormant wraps stay wrapped to the old key, which nobody uses
			// any more: they could never work again.
			await tx.teamKeyGrant.deleteMany({
				where: { granteeType: DORMANT_WRAP, granteeId: member.id },
			});
			await requestOrgKey(tx, orgId, member.id);
			await requestTeamKeysFor(tx, member);
			await record(tx, {
				orgId,
				actorUserId: userId,
				action: 'member.key.rotate',
				targetType: 'member',
				targetId: member.id,
				data: { keyId: input.keyId },
				request,
			});
		},
		{ timeout: 60_000 }
	);
}
