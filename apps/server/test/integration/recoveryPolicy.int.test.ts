import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { releaseAfter } from '../../src/services/OrgService';
import {
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrg,
	join,
	memberId,
	pub,
	removeMember,
	resetDatabase,
	setKeys,
	setMembershipKey,
	setPolicy,
} from '../helpers/org';

/// The org recovery policy, the membership recovery wrap and stale
/// membership keys (phase 2c, task 2).

const policy = (
	who: Who,
	orgId: string,
	body: {
		adminsSeeAllVaults?: boolean;
		recoveryEnabled?: boolean;
		exportAllowed?: boolean;
	}
) => api('PATCH', `/api/v1/orgs/${orgId}/policy`, who, body);

/// A recovery wrap, told apart from `WRAP` (the private wrap and grants).
const RECOVERY = 'wv1.x25519-xc20p.AAAA.BBBB.EEEE';

const putRecovery = (
	who: Who,
	orgId: string,
	orgKeyId = 1,
	envelope = RECOVERY
) =>
	api('PUT', `/api/v1/orgs/${orgId}/membership-key/recovery`, who, {
		orgKeyId,
		envelope,
	});

const codeOf = (r: { statusCode: number; json: () => { code?: string } }) => [
	r.statusCode,
	r.json().code,
];

const orgKeyOf = (orgId: string) =>
	prisma.orgKey.findUniqueOrThrow({ where: { orgId } });
const keyOf = (memberId: string) =>
	prisma.membershipKey.findUniqueOrThrow({ where: { memberId } });

const setRole = (by: Who, orgId: string, member: string, role: string) =>
	auth('organization/update-member-role', by, {
		memberId: member,
		role,
		organizationId: orgId,
	});

const rekey = (who: Who, orgId: string, members: string[], keyId = 2) =>
	api('POST', `/api/v1/orgs/${orgId}/keys/rekey`, who, {
		keyId,
		publicKey: pub(11),
		grants: members.map((m) => ({ memberId: m, keyId: 1, envelope: WRAP })),
	});

type SyncOrg = {
	id: string;
	policy: {
		adminsSeeAllVaults: boolean;
		recoveryEnabled: boolean;
		exportAllowed: boolean;
	};
	membership: {
		key: {
			recovery: { orgKeyId: number } | null;
			stale: boolean;
		} | null;
	};
};
const syncOrg = async (who: Who, orgId: string) =>
	(await api('GET', '/api/v1/sync', who))
		.json<{ orgs: SyncOrg[] }>()
		.orgs.find((o) => o.id === orgId)!;

/// An organisation with keys: owner (holder), an admin with the org key and
/// a plain member with a membership key.
async function setup() {
	const owner = await account('owner');
	const admin = await account('admin');
	const member = await account('member');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	const done = await api('GET', '/api/v1/key-requests', owner);
	for (const req of done.json<{ id: string; kind: string }[]>()) {
		if (req.kind !== 'org_key') continue;
		const granted = await api(
			'POST',
			`/api/v1/key-requests/${req.id}`,
			owner,
			{ envelope: WRAP }
		);
		expect(granted.statusCode).toBe(204);
	}
	const plainId = await join(owner, orgId, member, 'member');
	await setMembershipKey(member, orgId, pub(4));
	return { owner, admin, member, orgId, ownerId, adminId, plainId };
}

beforeEach(async () => {
	await resetDatabase();
});

test('recovery is off by default; a manager switches it on with a fresh session; a plain member gets 403', async () => {
	const { owner, admin, member, orgId } = await setup();
	expect((await orgKeyOf(orgId)).recoveryEnabled).toBe(false);

	expect(
		codeOf(await policy(member, orgId, { recoveryEnabled: true }))
	).toEqual([403, 'A-NATR']);
	expect(codeOf(await policy(owner, orgId, {}))).toEqual([400, 'V-IP']);

	await prisma.session.updateMany({
		where: { userId: admin.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	expect(
		codeOf(await policy(admin, orgId, { recoveryEnabled: true }))
	).toEqual([403, 'A-RA']);
	expect((await orgKeyOf(orgId)).recoveryEnabled).toBe(false);

	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect(await orgKeyOf(orgId)).toMatchObject({
		recoveryEnabled: true,
		adminsSeeAllVaults: true,
	});
	// The old body still works and leaves recovery alone.
	expect((await setPolicy(owner, orgId, true)).statusCode).toBe(204);
	expect((await orgKeyOf(orgId)).recoveryEnabled).toBe(true);
});

test('recovery cannot be switched on while D36 is off, and D36 cannot be switched off while recovery is on (409 RC-D36)', async () => {
	const { owner, orgId } = await setup();
	expect((await setPolicy(owner, orgId, false)).statusCode).toBe(204);
	expect(
		codeOf(await policy(owner, orgId, { recoveryEnabled: true }))
	).toEqual([409, 'RC-D36']);
	expect(
		codeOf(
			await policy(owner, orgId, {
				adminsSeeAllVaults: false,
				recoveryEnabled: true,
			})
		)
	).toEqual([409, 'RC-D36']);
	expect((await orgKeyOf(orgId)).recoveryEnabled).toBe(false);

	// Both on in one call.
	expect(
		(
			await policy(owner, orgId, {
				adminsSeeAllVaults: true,
				recoveryEnabled: true,
			})
		).statusCode
	).toBe(204);
	expect(codeOf(await setPolicy(owner, orgId, false))).toEqual([
		409,
		'RC-D36',
	]);
	expect(await orgKeyOf(orgId)).toMatchObject({
		recoveryEnabled: true,
		adminsSeeAllVaults: true,
	});
	// Both off in one call.
	expect(
		(
			await policy(owner, orgId, {
				adminsSeeAllVaults: false,
				recoveryEnabled: false,
			})
		).statusCode
	).toBe(204);
	expect(await orgKeyOf(orgId)).toMatchObject({
		recoveryEnabled: false,
		adminsSeeAllVaults: false,
	});
});

test('switching recovery off deletes every recovery wrap and every open recovery request of the org; the recovery org key id stays', async () => {
	const { owner, member, orgId, ownerId, plainId } = await setup();
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(owner, orgId)).statusCode).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);
	expect(
		await prisma.membershipKey.count({
			where: { orgId, recoveryWrap: { not: null } },
		})
	).toBe(2);

	await prisma.recoveryRequest.create({
		data: {
			orgId,
			memberId: plainId,
			userKeyId: 2,
			membershipKeyId: 1,
			recoveryOrgKeyId: 1,
		},
	});

	expect(
		(await policy(owner, orgId, { recoveryEnabled: false })).statusCode
	).toBe(204);

	for (const id of [ownerId, plainId]) {
		// The key was wrapped to org key 1 once (see the stale rule).
		expect(await keyOf(id)).toMatchObject({
			recoveryWrap: null,
			recoveryOrgKeyId: 1,
		});
	}
	expect(await prisma.recoveryRequest.count({ where: { orgId } })).toBe(0);
	expect((await syncOrg(member, orgId)).membership.key?.recovery).toBeNull();
});

test('a member stores a recovery wrap for the current org key; RC-OFF when off, RO-VER for an old org key id, RO-ORD while the org key is stale', async () => {
	const { owner, member, orgId, plainId } = await setup();
	const stranger = await account('stranger');
	const noKey = await account('nokey');
	await join(owner, orgId, noKey, 'member');

	expect(codeOf(await putRecovery(member, orgId))).toEqual([409, 'RC-OFF']);
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);

	expect(codeOf(await putRecovery(stranger, orgId))).toEqual([404, 'O-NF']);
	expect(codeOf(await putRecovery(noKey, orgId))).toEqual([409, 'M-NK']);
	expect(codeOf(await putRecovery(member, orgId, 2))).toEqual([
		409,
		'RO-VER',
	]);
	expect(codeOf(await putRecovery(member, orgId, 1, 'not-a-wrap'))).toEqual([
		400,
		'V-IP',
	]);
	expect(
		codeOf(
			await putRecovery(
				member,
				orgId,
				1,
				`wv1.x25519-xc20p.AAAA.BBBB.${'C'.repeat(512)}`
			)
		)
	).toEqual([400, 'V-IP']);

	expect((await putRecovery(member, orgId)).statusCode).toBe(204);
	expect(await keyOf(plainId)).toMatchObject({
		recoveryWrap: RECOVERY,
		recoveryOrgKeyId: 1,
	});

	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });
	expect(codeOf(await putRecovery(member, orgId))).toEqual([409, 'RO-ORD']);
});

test('the sync shows recoveryEnabled, the own recovery org key id and stale; the member list shows who has a current recovery wrap', async () => {
	const { owner, member, orgId, ownerId, adminId, plainId } = await setup();
	expect(await syncOrg(member, orgId)).toMatchObject({
		policy: { adminsSeeAllVaults: true, recoveryEnabled: false },
		membership: { key: { recovery: null, stale: false } },
	});

	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);

	const synced = await syncOrg(member, orgId);
	expect(synced).toMatchObject({
		policy: { recoveryEnabled: true },
		membership: { key: { recovery: { orgKeyId: 1 }, stale: false } },
	});
	// The own client never needs its recovery wrap.
	expect(JSON.stringify(synced)).not.toContain(RECOVERY);

	const url = `/api/v1/orgs/${orgId}/members`;
	const recovery = async (who: Who) =>
		Object.fromEntries(
			(await api('GET', url, who))
				.json<{ memberId: string; recovery: boolean }[]>()
				.map((m) => [m.memberId, m.recovery])
		);
	expect(await recovery(owner)).toEqual({
		[ownerId]: false,
		[adminId]: false,
		[plainId]: true,
	});
	expect((await api('GET', url, owner)).body).not.toContain(RECOVERY);
	// Like orgKeyGranted, only for owners and admins.
	expect(Object.values(await recovery(member))).toEqual([
		false,
		false,
		false,
	]);

	// A wrap to an older org key does not count.
	await prisma.membershipKey.update({
		where: { memberId: plainId },
		data: { recoveryOrgKeyId: 0 },
	});
	expect((await recovery(owner))[plainId]).toBe(false);
	expect((await syncOrg(member, orgId)).membership.key?.recovery).toBeNull();
	// Nor does a deleted wrap whose org key id stayed.
	await prisma.membershipKey.update({
		where: { memberId: plainId },
		data: { recoveryWrap: null, recoveryOrgKeyId: 1 },
	});
	expect((await recovery(owner))[plainId]).toBe(false);
	expect((await syncOrg(member, orgId)).membership.key?.recovery).toBeNull();
});

test('rotating the org key deletes recovery wraps to the old key id', async () => {
	const { owner, member, orgId, ownerId, adminId, plainId } = await setup();
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(owner, orgId)).statusCode).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);

	// Demoting the admin makes the org key stale; the owner rotates it,
	// after the own stale membership key (stood in for here, wrap kept).
	expect((await setRole(owner, orgId, adminId, 'member')).statusCode).toBe(
		200
	);
	expect(codeOf(await rekey(owner, orgId, [ownerId]))).toEqual([
		409,
		'RO-ORD',
	]);
	await prisma.membershipKey.update({
		where: { memberId: ownerId },
		data: { stale: false },
	});
	expect((await rekey(owner, orgId, [ownerId])).statusCode).toBe(204);

	for (const id of [ownerId, plainId]) {
		expect(await keyOf(id)).toMatchObject({
			recoveryWrap: null,
			recoveryOrgKeyId: 1,
		});
	}
	expect((await syncOrg(member, orgId)).membership.key?.recovery).toBeNull();
	// The client wraps again to the new org key.
	expect((await putRecovery(member, orgId, 2)).statusCode).toBe(204);
	expect(await keyOf(plainId)).toMatchObject({ recoveryOrgKeyId: 2 });
});

test('removing or demoting an org key holder while recovery is on marks every membership key with a recovery wrap stale; with recovery off nothing is marked', async () => {
	// Recovery off: nothing is marked.
	{
		const { owner, orgId, adminId } = await setup();
		expect((await removeMember(owner, orgId, adminId)).statusCode).toBe(
			200
		);
		expect((await orgKeyOf(orgId)).stale).toBe(true);
		expect(
			await prisma.membershipKey.count({ where: { orgId, stale: true } })
		).toBe(0);
	}
	await resetDatabase();

	// Recovery on, removal: the keys with a recovery wrap become stale.
	{
		const { owner, member, orgId, ownerId, adminId, plainId } =
			await setup();
		const other = await account('other');
		const otherId = await join(owner, orgId, other, 'member');
		await setMembershipKey(other, orgId, pub(5));
		expect(
			(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
		).toBe(204);
		expect((await putRecovery(owner, orgId)).statusCode).toBe(204);
		expect((await putRecovery(member, orgId)).statusCode).toBe(204);

		expect((await removeMember(owner, orgId, adminId)).statusCode).toBe(
			200
		);
		expect((await keyOf(ownerId)).stale).toBe(true);
		expect((await keyOf(plainId)).stale).toBe(true);
		// Without a recovery wrap the departed admin could never open it.
		expect((await keyOf(otherId)).stale).toBe(false);
		expect((await syncOrg(member, orgId)).membership.key?.stale).toBe(true);
	}
	await resetDatabase();

	// Recovery on, demotion: the demoted admin's own key too.
	{
		const { owner, admin, member, orgId, adminId, plainId } = await setup();
		expect(
			(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
		).toBe(204);
		expect((await putRecovery(admin, orgId)).statusCode).toBe(204);
		expect((await putRecovery(member, orgId)).statusCode).toBe(204);

		expect(
			(await setRole(owner, orgId, adminId, 'member')).statusCode
		).toBe(200);
		expect((await orgKeyOf(orgId)).stale).toBe(true);
		expect((await keyOf(adminId)).stale).toBe(true);
		expect((await keyOf(plainId)).stale).toBe(true);
	}
});

test('a membership key once wrapped to the org key becomes stale when a holder goes, even after recovery was switched off', async () => {
	const { owner, member, orgId, adminId, plainId } = await setup();
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);
	expect(
		(await policy(owner, orgId, { recoveryEnabled: false })).statusCode
	).toBe(204);

	expect((await removeMember(owner, orgId, adminId)).statusCode).toBe(200);

	// The departed admin could open the wrap while it existed.
	expect(await keyOf(plainId)).toMatchObject({
		recoveryWrap: null,
		stale: true,
	});
});

test('an org key holder leaving marks the membership keys once wrapped to the org key stale', async () => {
	const { owner, admin, member, orgId, plainId } = await setup();
	const other = await account('other');
	const otherId = await join(owner, orgId, other, 'member');
	await setMembershipKey(other, orgId, pub(5));
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);

	expect(
		(await auth('organization/leave', admin, { organizationId: orgId }))
			.statusCode
	).toBe(200);

	expect((await orgKeyOf(orgId)).stale).toBe(true);
	expect((await keyOf(plainId)).stale).toBe(true);
	expect((await keyOf(otherId)).stale).toBe(false);
});

test('releaseAfter marks the membership keys once wrapped to the org key stale for a member granted the current org key', async () => {
	const { owner, member, orgId, adminId, plainId } = await setup();
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);
	// As if the cascade of the member row had taken the grant: only the
	// orgkey.grant event tells.
	await prisma.orgKeyGrant.deleteMany({ where: { memberId: adminId } });
	const admin = await prisma.member.findUniqueOrThrow({
		where: { id: adminId },
	});

	await releaseAfter(admin);

	expect((await orgKeyOf(orgId)).stale).toBe(true);
	expect((await keyOf(plainId)).stale).toBe(true);
});

test('the policy change writes org.policy.update with recoveryEnabled; the wrap writes member.recovery.wrap', async () => {
	const { owner, member, orgId, plainId } = await setup();
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	// No change, no event.
	expect(
		(await policy(owner, orgId, { recoveryEnabled: true })).statusCode
	).toBe(204);
	expect((await putRecovery(member, orgId)).statusCode).toBe(204);

	const events = await prisma.auditEvent.findMany({
		where: {
			orgId,
			action: { in: ['org.policy.update', 'member.recovery.wrap'] },
		},
		orderBy: { createdAt: 'asc' },
	});
	expect(events).toMatchObject([
		{
			action: 'org.policy.update',
			actorUserId: owner.id,
			targetType: 'org',
			targetId: orgId,
			data: { recoveryEnabled: true },
		},
		{
			action: 'member.recovery.wrap',
			actorUserId: member.id,
			targetType: 'member',
			targetId: plainId,
			data: { orgKeyId: 1 },
		},
	]);
	expect(JSON.stringify(events)).not.toContain(RECOVERY);
});

test('only the fields that change land in the audit event; no change writes none', async () => {
	const { owner, orgId } = await setup();
	const events = () =>
		prisma.auditEvent.findMany({
			where: { orgId, action: 'org.policy.update' },
			orderBy: { createdAt: 'asc' },
		});
	const before = (await events()).length;
	// D36 and export are on already; only recovery changes.
	const all = { adminsSeeAllVaults: true, exportAllowed: true };
	expect(
		(await policy(owner, orgId, { ...all, recoveryEnabled: true }))
			.statusCode
	).toBe(204);
	expect(
		(await policy(owner, orgId, { ...all, recoveryEnabled: true }))
			.statusCode
	).toBe(204);
	const after = await events();
	expect(after).toHaveLength(before + 1);
	expect(after.at(-1)!.data).toEqual({ recoveryEnabled: true });
});

test('policy accepts exportAllowed and sync reports it', async () => {
	const { owner, admin, orgId } = await setup();
	expect((await syncOrg(owner, orgId)).policy.exportAllowed).toBe(true);
	expect(
		(await policy(owner, orgId, { exportAllowed: false })).statusCode
	).toBe(204);
	expect((await orgKeyOf(orgId)).exportAllowed).toBe(false);
	expect((await syncOrg(admin, orgId)).policy).toMatchObject({
		exportAllowed: false,
		adminsSeeAllVaults: true,
	});
	const audit = await prisma.auditEvent.findFirstOrThrow({
		where: { orgId, action: 'org.policy.update' },
		orderBy: { createdAt: 'desc' },
	});
	expect(audit.data).toMatchObject({ exportAllowed: false });
	expect(
		(await policy(admin, orgId, { exportAllowed: true })).statusCode
	).toBe(204);
	expect((await orgKeyOf(orgId)).exportAllowed).toBe(true);
});

test('member cannot change it', async () => {
	const { member, orgId } = await setup();
	expect(
		codeOf(await policy(member, orgId, { exportAllowed: false }))
	).toEqual([403, 'A-NATR']);
	expect((await orgKeyOf(orgId)).exportAllowed).toBe(true);
});
