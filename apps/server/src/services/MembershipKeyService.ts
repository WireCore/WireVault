import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { requireMember } from 'services/OrgService';
import { lockOrg } from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// The caller's membership key wrapped to the current org key
/// (`wirevault/membership-recovery/v1`), replacing an older recovery wrap.
/// 409 RC-OFF while recovery is off, M-VER without a membership key, RO-VER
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
		if (!key) throw new HttpError(409, ErrorCodes.MEMBER_KEY_VERSION);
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
