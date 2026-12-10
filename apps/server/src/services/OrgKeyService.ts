import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { requestOrgKey, requireMember } from 'services/OrgService';
import { requestTeamKeysFor } from 'services/TeamKeyService';
import { ensureAllMembersTeam } from 'services/TeamService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError } from 'utils/http';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type MembershipInput = { publicKey: string; privateWrap: string };

/// Turns the unique violation of a parallel request into its 409.
const exists = (code: ErrorCodes) => (error: unknown) => {
	throw error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === 'P2002'
		? new HttpError(409, code)
		: error;
};

async function createMembershipKey(
	tx: Tx,
	member: { id: string; organizationId: string; userId: string },
	input: MembershipInput
) {
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	await tx.membershipKey
		.create({
			data: {
				memberId: member.id,
				orgId: member.organizationId,
				userId: member.userId,
				keyId: 1,
				publicKey,
				privateWrap: input.privateWrap,
			},
		})
		.catch(exists(ErrorCodes.MEMBER_KEY_EXISTS));
	await record(tx, {
		orgId: member.organizationId,
		actorUserId: member.userId,
		action: 'member.key.create',
		targetType: 'member',
		targetId: member.id,
		request: authRequest.getStore(),
	});
}

/// The org key, once: the public half, the caller's membership key (unless
/// they have one) and the private half wrapped to it. Then every other owner
/// and admin with a membership key gets an `org_key` request, and the
/// organisation its all-members team (still without a key).
export async function createOrgKeys(
	userId: string,
	orgId: string,
	input: {
		publicKey: string;
		membership?: MembershipInput;
		grant: { envelope: string };
	}
) {
	const member = await requireMember(userId, orgId, true);
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		if (await tx.orgKey.findUnique({ where: { orgId } })) {
			throw new HttpError(409, ErrorCodes.ORG_KEYS_EXIST);
		}
		const hasKey = await tx.membershipKey.findUnique({
			where: { memberId: member.id },
		});
		if (hasKey && input.membership) {
			throw new HttpError(409, ErrorCodes.MEMBER_KEY_EXISTS);
		}
		if (!hasKey && !input.membership) {
			throw new HttpError(409, ErrorCodes.MEMBER_NO_KEY);
		}
		await tx.orgKey
			.create({ data: { orgId, keyId: 1, publicKey } })
			.catch(exists(ErrorCodes.ORG_KEYS_EXIST));
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'org.keys.create',
			targetType: 'org',
			targetId: orgId,
			data: { keyId: 1 },
			request,
		});
		if (input.membership) {
			await createMembershipKey(tx, member, input.membership);
		}
		await tx.orgKeyGrant.create({
			data: {
				orgId,
				memberId: member.id,
				keyId: 1,
				envelope: input.grant.envelope,
			},
		});
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'orgkey.grant',
			targetType: 'member',
			targetId: member.id,
			data: { keyId: 1 },
			request,
		});
		await requestOrgKey(tx, orgId);
		await ensureAllMembersTeam(tx, orgId, userId);
	});
}

/// The caller's own membership key. An owner or admin then waits for an
/// `org_key` request to be fulfilled, if the organisation has keys, and every
/// member for a `team_key` request of each of their teams with a key.
export async function createOwnMembershipKey(
	userId: string,
	orgId: string,
	input: MembershipInput
) {
	const member = await requireMember(userId, orgId);
	await prisma.$transaction(async (tx) => {
		await createMembershipKey(tx, member, input);
		// Only owners and admins get one.
		await requestOrgKey(tx, orgId, member.id);
		await requestTeamKeysFor(tx, member);
	});
}
