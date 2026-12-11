import { authRequest, record } from 'services/AuditService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError } from 'utils/http';
import type { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;

export type TeamKeyInput = {
	keyId: number;
	publicKey: string;
	grants: {
		granteeType: string;
		granteeId: string;
		envelope: string;
		orgKeyId?: number;
	}[];
};

/// An org wrap names the org key it was made for: 400 V-IP without it, 409
/// RO-VER when the org key changed meanwhile (read under the org lock).
export function assertOrgKeyId(orgKeyId: number | undefined, current: number) {
	if (orgKeyId === undefined) {
		throw new HttpError(400, ErrorCodes.INVALID_PAYLOAD, 'orgKeyId');
	}
	if (orgKeyId !== current) {
		throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
	}
}

type Recipient = {
	granteeType: string;
	granteeId: string;
	keyId: number;
	role?: string;
};

/// A rotation wraps the new key to exactly the recipients the server computed:
/// each once, with its role where there is one (409 RO-SET), to its current
/// key (409 RO-VER for any other `keyId`).
export function assertRecipients(expected: Recipient[], given: Recipient[]) {
	const key = (r: Recipient) => `${r.granteeType}:${r.granteeId}`;
	const wanted = new Map(expected.map((r) => [key(r), r]));
	const seen = new Set(given.map(key));
	if (
		seen.size !== given.length ||
		seen.size !== wanted.size ||
		given.some(
			(g) => !wanted.has(key(g)) || wanted.get(key(g))!.role !== g.role
		)
	) {
		throw new HttpError(409, ErrorCodes.ROTATION_SET);
	}
	if (given.some((g) => wanted.get(key(g))!.keyId !== g.keyId)) {
		throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
	}
}

/// The first key of a team (409 T-KE if it has one): the public half and the
/// private half wrapped to the caller's membership key and, exactly while D36
/// is on, to the current org key (400 V-IP for any other set of wraps, 409
/// RO-VER for a wrap to an older org key, 409 RO-ORD while the org key or the
/// caller's own membership key is stale). Every other
/// team member with a membership key then gets a `team_key` request. Call it
/// under the org lock.
export async function createTeamKey(
	tx: Tx,
	team: { id: string; organizationId: string },
	caller: { id: string; userId: string },
	input: TeamKeyInput
) {
	const orgId = team.organizationId;
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	if (await tx.teamKey.findUnique({ where: { teamId: team.id } })) {
		throw new HttpError(409, ErrorCodes.TEAM_KEY_EXISTS);
	}
	const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
	if (!orgKey) throw new HttpError(409, ErrorCodes.ORG_NO_KEYS);
	// The org wrap would stay open to whoever lost the stale org key.
	if (orgKey.adminsSeeAllVaults && orgKey.stale) {
		throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
	}
	const ownKey = await tx.membershipKey.findUnique({
		where: { memberId: caller.id },
	});
	if (!ownKey) throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
	// The new key would stay open to whoever lost the stale membership key.
	if (ownKey.stale) throw new HttpError(409, ErrorCodes.ROTATION_ORDER);
	const expected = [
		`member:${caller.id}`,
		...(orgKey.adminsSeeAllVaults ? [`org:${orgId}`] : []),
	];
	const given = input.grants.map((g) => `${g.granteeType}:${g.granteeId}`);
	if (
		given.length !== expected.length ||
		!expected.every((e) => given.includes(e))
	) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			orgKey.adminsSeeAllVaults
				? 'grants are the own member wrap and the org wrap'
				: 'grants are the own member wrap'
		);
	}
	for (const g of input.grants) {
		if (g.granteeType === 'org') assertOrgKeyId(g.orgKeyId, orgKey.keyId);
	}
	await tx.teamKey.create({
		data: { teamId: team.id, keyId: input.keyId, publicKey },
	});
	await tx.teamKeyGrant.createMany({
		data: input.grants.map((g) => ({
			teamId: team.id,
			granteeType: g.granteeType,
			granteeId: g.granteeId,
			keyId: input.keyId,
			envelope: g.envelope,
		})),
	});
	await record(tx, {
		orgId,
		actorUserId: caller.userId,
		action: 'team.keys.create',
		targetType: 'team',
		targetId: team.id,
		data: { teamId: team.id, keyId: input.keyId },
		request: authRequest.getStore(),
	});
	await requestTeamKey(tx, team);
}

/// `team_key` requests for the team members with a membership key but no
/// wrap of the current team key (only for `memberId`, if given). The unique
/// index drops duplicates.
export async function requestTeamKey(
	tx: Tx,
	team: { id: string; organizationId: string },
	memberId?: string
) {
	const key = await tx.teamKey.findUnique({ where: { teamId: team.id } });
	if (!key) return;
	const users = await tx.teamMember.findMany({
		where: { teamId: team.id },
		select: { userId: true },
	});
	const holders = await tx.teamKeyGrant.findMany({
		where: { teamId: team.id, granteeType: 'member', keyId: key.keyId },
		select: { granteeId: true },
	});
	const members = await tx.member.findMany({
		where: {
			organizationId: team.organizationId,
			userId: { in: users.map((u) => u.userId) },
			dormantAt: null,
			membershipKey: { isNot: null },
			id: {
				...(memberId ? { equals: memberId } : {}),
				notIn: holders.map((h) => h.granteeId),
			},
		},
		select: { id: true },
	});
	await tx.keyRequest.createMany({
		data: members.map((m) => ({
			orgId: team.organizationId,
			kind: 'team_key',
			teamId: team.id,
			memberId: m.id,
			keyId: key.keyId,
		})),
		skipDuplicates: true,
	});
}

/// After a member created their membership key: a `team_key` request for each
/// of their teams that has a key.
export async function requestTeamKeysFor(
	tx: Tx,
	member: { id: string; organizationId: string; userId: string }
) {
	const teams = await tx.team.findMany({
		where: {
			organizationId: member.organizationId,
			dormantAt: null,
			members: { some: { userId: member.userId } },
		},
	});
	for (const team of teams) await requestTeamKey(tx, team, member.id);
}

/// D36 on: `team_org` requests for the teams whose current key has no org
/// wrap.
export async function requestTeamOrg(tx: Tx, orgId: string) {
	const keys = await tx.teamKey.findMany({
		where: { team: { organizationId: orgId, dormantAt: null } },
		include: {
			team: {
				select: {
					keyGrants: {
						where: { granteeType: 'org' },
						select: { keyId: true },
					},
				},
			},
		},
	});
	await tx.keyRequest.createMany({
		data: keys
			.filter((k) => !k.team.keyGrants.some((g) => g.keyId === k.keyId))
			.map((k) => ({
				orgId,
				kind: 'team_org',
				teamId: k.teamId,
				keyId: k.keyId,
			})),
		skipDuplicates: true,
	});
}
