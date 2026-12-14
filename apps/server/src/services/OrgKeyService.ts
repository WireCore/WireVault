import prisma from 'database';
import { authRequest, record } from 'services/AuditService';
import { lockProvenKey } from 'services/KeyService';
import {
	activeManager,
	requestOrgKey,
	requestVaultOrg,
	requireMember,
} from 'services/OrgService';
import { requestTeamKeysFor, requestTeamOrg } from 'services/TeamKeyService';
import { ensureAllMembersTeam } from 'services/TeamService';
import { exposeVaults, liveGrants, lockOrg } from 'services/VaultService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError, toBase64 } from 'utils/http';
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

/// `provenKeyId`: the account key the session proved; the private half is
/// wrapped to it (403 K-PR once another key is active).
async function createMembershipKey(
	tx: Tx,
	member: { id: string; organizationId: string; userId: string },
	input: MembershipInput,
	provenKeyId: number
) {
	await lockProvenKey(tx, member.userId, provenKeyId, false);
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
	provenKeyId: number,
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
			await createMembershipKey(
				tx,
				member,
				input.membership,
				provenKeyId
			);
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
	provenKeyId: number,
	orgId: string,
	input: MembershipInput
) {
	const member = await requireMember(userId, orgId);
	await prisma.$transaction(async (tx) => {
		await createMembershipKey(tx, member, input, provenKeyId);
		// Only owners and admins get one.
		await requestOrgKey(tx, orgId, member.id);
		await requestTeamKeysFor(tx, member);
	});
}

/// The automation account keys wrapped to the org key: a rekey must re-wrap
/// each (none when orphaned: nobody can open them).
const serviceWraps = (tx: Tx, orgId: string) =>
	tx.userKeys.findMany({
		where: {
			user: { serviceOrgId: orgId, serviceKind: 'automation' },
			orgWrap: { not: null },
		},
		orderBy: { userId: 'asc' },
	});

/// The org key, the members who get the new one (every owner and admin with a
/// membership key that is not stale: a departed holder of the org key could
/// open a stale one; they get an `org_key` request, fulfilled once they
/// rotated it), whether nobody holds the current one (`orphaned`),
/// whether `callerId` does, and the vault org grants (of each live key
/// version: the vault's and, while it rotates, the old one) that must be
/// wrapped to the new key (none when orphaned: nobody can open them).
async function rekeyState(tx: Tx, orgId: string, callerId: string) {
	const orgKey = await tx.orgKey.findUnique({ where: { orgId } });
	if (!orgKey) throw new HttpError(409, ErrorCodes.ORG_NO_KEYS);
	const holders = await tx.orgKeyGrant.findMany({
		where: { orgId, keyId: orgKey.keyId, member: activeManager },
		select: { memberId: true },
	});
	const recipients = await tx.member.findMany({
		where: {
			organizationId: orgId,
			dormantAt: null,
			role: { in: ['owner', 'admin'] },
			membershipKey: { is: { stale: false } },
		},
		include: { membershipKey: true },
		orderBy: { createdAt: 'asc' },
	});
	const orphaned = holders.length === 0;
	const vaults = orphaned ? [] : await liveGrants(tx, 'org', orgId);
	const accounts = orphaned ? [] : await serviceWraps(tx, orgId);
	return {
		orgKey,
		orphaned,
		holds: holders.some((h) => h.memberId === callerId),
		recipients,
		vaults,
		accounts,
	};
}

/// What a new org key needs (org managers only): the key ids, the recipients
/// to wrap it to and, while D36 is on, the team keys whose org wrap may move
/// to it.
export async function rekeyInfo(userId: string, orgId: string) {
	const caller = await requireMember(userId, orgId, true);
	const { orgKey, orphaned, recipients, vaults, accounts } = await rekeyState(
		prisma,
		orgId,
		caller.id
	);
	const teams = orgKey.adminsSeeAllVaults
		? await prisma.teamKey.findMany({
				where: { team: { organizationId: orgId } },
				orderBy: { teamId: 'asc' },
			})
		: [];
	return {
		fromKeyId: orgKey.keyId,
		toKeyId: orgKey.keyId + 1,
		orphaned,
		stale: orgKey.stale,
		recipients: recipients.map((m) => ({
			memberId: m.id,
			keyId: m.membershipKey!.keyId,
			publicKey: toBase64(m.membershipKey!.publicKey),
		})),
		teams: teams.map((k) => ({
			teamId: k.teamId,
			keyId: k.keyId,
			publicKey: toBase64(k.publicKey),
		})),
		vaults,
		// Unwrap with the current org key, wrap to the new one.
		serviceAccounts: accounts.map((k) => ({
			accountId: k.userId,
			orgKeyId: k.orgWrapKeyId,
			envelope: k.orgWrap,
		})),
	};
}

/// A new org key pair `keyId + 1` (org managers only): when nobody holds the
/// current one (`orphaned`, any manager) or when it is stale and the caller
/// holds it. The caller's own membership key must not be stale (409
/// RO-ORD; M-NK without one). `grants` must be exactly the recipients of
/// `rekeyInfo` (409 RO-SET), each naming the membership key `keyId` it is
/// wrapped to (409 RO-VER for another than the current one). The old grants go; the org wraps of team keys
/// move with it (`teamOrgGrants`) or become `team_org` requests. A team only
/// the old org wrap holds must move (409 T-LK). The vault org grants were
/// made for the old key: when stale, `vaultOrgGrants` must re-wrap exactly
/// the `vaults` of `rekeyInfo` (409 RO-SET) and replace them in place; when
/// orphaned nobody can, so they go and become `vault_org` requests. Either
/// way the vaults need a new key (orphaned: exposed), and so does every team
/// key with a wrap to a stale old key. `serviceAccountWraps` re-wraps exactly
/// the automation account keys of `rekeyInfo` (409 RO-SET); orphaned, their
/// org wraps go (no new token for them then).
export async function rekey(
	userId: string,
	orgId: string,
	input: {
		keyId: number;
		publicKey: string;
		grants: { memberId: string; keyId: number; envelope: string }[];
		teamOrgGrants?: { teamId: string; envelope: string }[];
		vaultOrgGrants?: {
			vaultId: string;
			keyVersion: number;
			envelope: string;
		}[];
		serviceAccountWraps?: { accountId: string; envelope: string }[];
	}
) {
	await requireMember(userId, orgId, true);
	const publicKey = fromBase64(input.publicKey, 'publicKey', 32);
	const request = authRequest.getStore();
	await prisma.$transaction(async (tx) => {
		await lockOrg(tx, orgId);
		// Requests first, before any plain read starts the snapshot: a
		// fulfilment holding one (with a wrap made for the old key) commits
		// before, and its grant is then part of the sets checked below, or it
		// finds the request gone.
		await tx.keyRequest.deleteMany({
			where: {
				orgId,
				kind: { in: ['org_key', 'vault_org', 'team_org'] },
			},
		});
		const caller = await requireMember(userId, orgId, true, tx);
		const { orgKey, orphaned, holds, recipients, vaults, accounts } =
			await rekeyState(tx, orgId, caller.id);
		if (!orphaned && !orgKey.stale) {
			throw new HttpError(409, ErrorCodes.ORG_KEYS_EXIST);
		}
		if (!orphaned && !holds) {
			throw new HttpError(403, ErrorCodes.AUTH_NO_ACCESS_TO_RESOURCE);
		}
		// The caller rotates a stale membership key first; without one there
		// is nothing to wrap the new key to.
		if (!recipients.some((r) => r.id === caller.id)) {
			const key = await tx.membershipKey.findUnique({
				where: { memberId: caller.id },
			});
			throw new HttpError(
				409,
				key ? ErrorCodes.ROTATION_ORDER : ErrorCodes.MEMBER_NO_KEY
			);
		}
		if (input.keyId !== orgKey.keyId + 1) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		const given = new Set(input.grants.map((g) => g.memberId));
		if (
			given.size !== input.grants.length ||
			given.size !== recipients.length ||
			!recipients.every((r) => given.has(r.id))
		) {
			throw new HttpError(409, ErrorCodes.ROTATION_SET);
		}
		// A recipient that rotated its membership key since `rekeyInfo`.
		const keyIdOf = new Map(
			recipients.map((r) => [r.id, r.membershipKey!.keyId])
		);
		if (input.grants.some((g) => keyIdOf.get(g.memberId) !== g.keyId)) {
			throw new HttpError(409, ErrorCodes.ROTATION_VERSION);
		}
		const vaultGrants = input.vaultOrgGrants ?? [];
		const givenVaults = new Set(
			vaultGrants.map((g) => `${g.vaultId}:${g.keyVersion}`)
		);
		if (
			givenVaults.size !== vaultGrants.length ||
			givenVaults.size !== vaults.length ||
			!vaults.every((v) => givenVaults.has(`${v.id}:${v.keyVersion}`))
		) {
			throw new HttpError(409, ErrorCodes.ROTATION_SET);
		}
		// Every automation account key, re-wrapped (409 RO-SET); when
		// orphaned nobody can, and the wraps go.
		const accountWraps = input.serviceAccountWraps ?? [];
		const givenAccounts = new Set(accountWraps.map((w) => w.accountId));
		if (
			givenAccounts.size !== accountWraps.length ||
			givenAccounts.size !== accounts.length ||
			!accounts.every((k) => givenAccounts.has(k.userId))
		) {
			throw new HttpError(409, ErrorCodes.ROTATION_SET);
		}
		const teamGrants = input.teamOrgGrants ?? [];
		const teamIds = teamGrants.map((g) => g.teamId);
		const teamKeys = await tx.teamKey.findMany({
			where: { teamId: { in: teamIds }, team: { organizationId: orgId } },
		});
		if (
			(teamIds.length > 0 && !orgKey.adminsSeeAllVaults) ||
			new Set(teamIds).size !== teamIds.length ||
			teamKeys.length !== teamIds.length
		) {
			throw new HttpError(
				400,
				ErrorCodes.INVALID_PAYLOAD,
				'teamOrgGrants'
			);
		}
		// A team key only the old org wrap opens would be lost with it.
		if (!orphaned) {
			const keys = await tx.teamKey.findMany({
				where: { team: { organizationId: orgId } },
				include: { team: { select: { keyGrants: true } } },
				orderBy: { teamId: 'asc' },
			});
			const lost = keys
				.filter((k) => {
					const wraps = k.team.keyGrants.filter(
						(g) => g.keyId === k.keyId
					);
					return (
						wraps.some((g) => g.granteeType === 'org') &&
						!wraps.some((g) => g.granteeType === 'member') &&
						!teamIds.includes(k.teamId)
					);
				})
				.map((k) => k.teamId);
			if (lost.length > 0) {
				throw new HttpError(
					409,
					ErrorCodes.TEAM_LAST_KEY_HOLDER,
					undefined,
					{ teamIds: lost }
				);
			}
		}
		await tx.orgKeyGrant.deleteMany({ where: { orgId } });
		await tx.orgKey.update({
			where: { orgId },
			data: { keyId: input.keyId, publicKey, stale: false },
		});
		// The clients wrap their membership keys to the new org key again;
		// `recoveryOrgKeyId` stays (see `orgKeyLost`).
		await tx.membershipKey.updateMany({
			where: { orgId, recoveryOrgKeyId: { lt: input.keyId } },
			data: { recoveryWrap: null },
		});
		await tx.userKeys.updateMany({
			where: { user: { serviceOrgId: orgId, serviceKind: 'automation' } },
			data: { orgWrap: null, orgWrapKeyId: null },
		});
		for (const w of accountWraps) {
			await tx.userKeys.update({
				where: { userId: w.accountId },
				data: { orgWrap: w.envelope, orgWrapKeyId: input.keyId },
			});
		}
		await tx.orgKeyGrant.createMany({
			data: input.grants.map((g) => ({
				orgId,
				memberId: g.memberId,
				keyId: input.keyId,
				envelope: g.envelope,
			})),
		});
		for (const g of input.grants) {
			await record(tx, {
				orgId,
				actorUserId: userId,
				action: 'orgkey.grant',
				targetType: 'member',
				targetId: g.memberId,
				data: { keyId: input.keyId },
				request,
			});
		}
		// Whoever lost the stale org key can open every team key wrapped to
		// it, also one wrapped after the loss: those rotate too.
		if (orgKey.stale) {
			await tx.teamKey.updateMany({
				where: {
					team: {
						organizationId: orgId,
						keyGrants: {
							some: { granteeType: 'org', granteeId: orgId },
						},
					},
				},
				data: { stale: true },
			});
		}
		await tx.teamKeyGrant.deleteMany({
			where: { granteeType: 'org', granteeId: orgId },
		});
		const envelopeOf = new Map(
			teamGrants.map((g) => [g.teamId, g.envelope])
		);
		await tx.teamKeyGrant.createMany({
			data: teamKeys.map((k) => ({
				teamId: k.teamId,
				granteeType: 'org',
				granteeId: orgId,
				keyId: k.keyId,
				envelope: envelopeOf.get(k.teamId)!,
			})),
		});
		if (orgKey.adminsSeeAllVaults) {
			const withOrgGrant = {
				ownerOrgId: orgId,
				grants: { some: { granteeType: 'org', granteeId: orgId } },
			};
			if (orphaned) {
				await exposeVaults(tx, withOrgGrant);
				await tx.vaultGrant.deleteMany({
					where: { granteeType: 'org', granteeId: orgId },
				});
			} else {
				await tx.vault.updateMany({
					where: withOrgGrant,
					data: { keyStale: true },
				});
				for (const g of vaultGrants) {
					await tx.vaultGrant.updateMany({
						where: {
							vaultId: g.vaultId,
							granteeType: 'org',
							granteeId: orgId,
							keyVersion: g.keyVersion,
						},
						data: { envelope: g.envelope },
					});
				}
			}
			await requestVaultOrg(tx, orgId, input.keyId);
			await requestTeamOrg(tx, orgId);
		}
		await requestOrgKey(tx, orgId);
		await record(tx, {
			orgId,
			actorUserId: userId,
			action: 'orgkey.rotate',
			targetType: 'org',
			targetId: orgId,
			data: { fromKeyId: orgKey.keyId, keyId: input.keyId, orphaned },
			request,
		});
	});
}
