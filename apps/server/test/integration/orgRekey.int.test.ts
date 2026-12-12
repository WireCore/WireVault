import { beforeEach, expect, test, vi } from 'vitest';
import prisma from '../../src/database';
import { releaseAfter } from '../../src/services/OrgService';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrg,
	createOrgVault,
	grantOrgKeys,
	join,
	memberId,
	pub,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';

/// A new org key (phase 2b, task 3): `GET`/`POST /orgs/:orgId/keys/rekey`
/// for an org key without holders and as step 1 of the rotation; plus the
/// audit of `releaseAfter`.

type Rekey = {
	fromKeyId: number;
	toKeyId: number;
	orphaned: boolean;
	stale: boolean;
	recipients: { memberId: string; keyId: number; publicKey: string }[];
	teams: { teamId: string; keyId: number; publicKey: string }[];
};

const rekeyInfo = (who: Who, orgId: string) =>
	api('GET', `/api/v1/orgs/${orgId}/keys/rekey`, who);

const rekey = (
	who: Who,
	orgId: string,
	members: string[],
	opts: {
		keyId?: number;
		memberKeyId?: number;
		teams?: string[];
		vaults?: { id: string; keyVersion: number }[];
	} = {}
) =>
	api('POST', `/api/v1/orgs/${orgId}/keys/rekey`, who, {
		keyId: opts.keyId ?? 2,
		publicKey: pub(11),
		grants: members.map((m) => ({
			memberId: m,
			keyId: opts.memberKeyId ?? 1,
			envelope: WRAP,
		})),
		...(opts.teams && {
			teamOrgGrants: opts.teams.map((teamId) => ({
				teamId,
				envelope: WRAP,
			})),
		}),
		...(opts.vaults && {
			vaultOrgGrants: opts.vaults.map((v) => ({
				vaultId: v.id,
				keyVersion: v.keyVersion,
				envelope: REWRAP,
			})),
		}),
	});

/// A wrap to the new org key, told apart from `WRAP`.
const REWRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';

const setRole = (by: Who, orgId: string, member: string, role: string) =>
	auth('organization/update-member-role', by, {
		memberId: member,
		role,
		organizationId: orgId,
	});

/// A team of `who` with a member wrap and the org wrap.
async function createTeam(who: Who, orgId: string) {
	const response = await api('POST', `/api/v1/orgs/${orgId}/teams`, who, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{
					granteeType: 'member',
					granteeId: await memberId(orgId, who),
					envelope: WRAP,
				},
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect(response.statusCode).toBe(201);
	return response.json<{ id: string }>().id;
}

const orgKeyOf = (orgId: string) =>
	prisma.orgKey.findUniqueOrThrow({ where: { orgId } });
const holders = async (orgId: string) =>
	(await prisma.orgKeyGrant.findMany({ where: { orgId } }))
		.map((g) => `${g.memberId}:${g.keyId}`)
		.sort();

beforeEach(async () => {
	await resetDatabase();
});

test('rekey of an orphaned org key: any org manager may; grants must equal the managers with membership keys (RO-SET); org vaults become keyStale', async () => {
	const owner = await account('owner');
	const admin = await account('admin');
	const noKey = await account('nokey');
	const plain = await account('plain');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	// An admin without a membership key is no recipient.
	await join(owner, orgId, noKey, 'admin');
	const plainId = await join(owner, orgId, plain, 'member');
	await setMembershipKey(plain, orgId, pub(4));
	const teamId = await createTeam(owner, orgId);
	const created = await createOrgVault(owner, orgId);
	const vaultId = created.json<{ id: string }>().id;

	// Not orphaned and not stale: nothing to do.
	const fresh = await rekey(owner, orgId, [ownerId, adminId]);
	expect([fresh.statusCode, fresh.json().code]).toEqual([409, 'O-KE']);

	// The holder left while the org key was being made (2a's parking lot).
	await prisma.orgKeyGrant.deleteMany({ where: { orgId } });

	expect((await rekeyInfo(plain, orgId)).statusCode).toBe(403);
	expect((await rekeyInfo(stranger, orgId)).statusCode).toBe(404);
	const info = await rekeyInfo(admin, orgId);
	expect(info.statusCode).toBe(200);
	const body = info.json<Rekey>();
	expect(body).toMatchObject({
		fromKeyId: 1,
		toKeyId: 2,
		orphaned: true,
		stale: false,
		teams: [{ teamId, keyId: 1, publicKey: pub(7) }],
	});
	expect(body.recipients.map((r) => r.memberId).sort()).toEqual(
		[ownerId, adminId].sort()
	);
	expect(body.recipients.find((r) => r.memberId === adminId)).toEqual({
		memberId: adminId,
		keyId: 1,
		publicKey: pub(3),
	});

	for (const [who, grants, keyId, status, code] of [
		[plain, [ownerId, adminId], 2, 403, 'A-NATR'],
		[stranger, [ownerId, adminId], 2, 404, 'O-NF'],
		[admin, [ownerId, adminId], 3, 409, 'RO-VER'],
		[admin, [adminId], 2, 409, 'RO-SET'],
		[admin, [ownerId, adminId, plainId], 2, 409, 'RO-SET'],
		[admin, [ownerId, adminId, adminId], 2, 409, 'RO-SET'],
	] as const) {
		const refused = await rekey(who, orgId, [...grants], { keyId });
		expect([refused.statusCode, refused.json().code]).toEqual([
			status,
			code,
		]);
	}
	// A manager without a membership key has nothing to get it with.
	const keyless = await rekey(noKey, orgId, [ownerId, adminId]);
	expect([keyless.statusCode, keyless.json().code]).toEqual([409, 'M-NK']);
	// Each grant names the membership key it is wrapped to.
	const old = await rekey(admin, orgId, [ownerId, adminId], {
		memberKeyId: 2,
	});
	expect([old.statusCode, old.json().code]).toEqual([409, 'RO-VER']);
	expect(await holders(orgId)).toEqual([]);

	const done = await rekey(admin, orgId, [ownerId, adminId]);
	expect(done.statusCode).toBe(204);
	const key = await orgKeyOf(orgId);
	expect(key).toMatchObject({ keyId: 2, stale: false });
	expect(Buffer.from(key.publicKey).toString('base64')).toBe(pub(11));
	expect(await holders(orgId)).toEqual(
		[`${ownerId}:2`, `${adminId}:2`].sort()
	);
	const vault = await prisma.vault.findUniqueOrThrow({
		where: { id: vaultId },
	});
	expect(vault.keyStale).toBe(true);
	expect(vault.exposedAt).not.toBeNull();
	// Nobody could re-wrap the org grant: it goes, and is asked for again.
	expect(
		await prisma.vaultGrant.count({ where: { granteeType: 'org' } })
	).toBe(0);
	expect(
		await prisma.keyRequest.findMany({
			where: { kind: 'vault_org' },
			select: { vaultId: true, keyId: true },
		})
	).toEqual([{ vaultId, keyId: 2 }]);
	// The dead org grant no longer manages the vault.
	const ownerGrant = await prisma.vaultGrant.findFirstOrThrow({
		where: { vaultId, granteeId: ownerId },
	});
	const last = await api(
		'DELETE',
		`/api/v1/vaults/${vaultId}/grants/${ownerGrant.id}`,
		owner
	);
	expect([last.statusCode, last.json().code]).toEqual([409, 'O-LM']);
	// The team's org wrap was made for the old key: gone, asked for again.
	expect(
		await prisma.teamKeyGrant.count({
			where: { teamId, granteeType: 'org' },
		})
	).toBe(0);
	expect(
		await prisma.keyRequest.count({
			where: { orgId, kind: 'team_org', teamId },
		})
	).toBe(1);
	const audit = await prisma.auditEvent.findFirstOrThrow({
		where: { orgId, action: 'orgkey.rotate' },
	});
	expect(audit).toMatchObject({
		actorUserId: admin.id,
		data: { fromKeyId: 1, keyId: 2, orphaned: true },
	});
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'orgkey.grant',
				data: { path: '$.keyId', equals: 2 },
			},
		})
	).toBe(2);

	// The sync shows the new key and the own grant.
	const sync = await api('GET', '/api/v1/sync', admin);
	expect(
		sync.json<{ orgs: { id: string; orgKey: unknown }[] }>().orgs[0].orgKey
	).toMatchObject({
		keyId: 2,
		publicKey: pub(11),
		grant: { envelope: WRAP },
	});

	// Now it has holders again and is not stale.
	const again = await rekey(admin, orgId, [ownerId, adminId], { keyId: 3 });
	expect([again.statusCode, again.json().code]).toEqual([409, 'O-KE']);
});

test('rekey of a stale org key needs the current org key; old org key grants are gone afterwards', async () => {
	const owner = await account('owner');
	const a = await account('a');
	const b = await account('b');
	const waiting = await account('waiting');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const aId = await join(owner, orgId, a, 'admin');
	const bId = await join(owner, orgId, b, 'admin');
	await setMembershipKey(a, orgId, pub(3));
	await setMembershipKey(b, orgId, pub(4));
	await grantOrgKeys(owner);
	// Joins after the grant round: holds no org key, but is a recipient.
	const waitingId = await join(owner, orgId, waiting, 'admin');
	await setMembershipKey(waiting, orgId, pub(5));
	const kept = await createTeam(owner, orgId);
	const dropped = await createTeam(owner, orgId);
	// Held only through the org wrap.
	const orgOnly = await createTeam(owner, orgId);
	await prisma.teamKeyGrant.deleteMany({
		where: { teamId: orgOnly, granteeType: 'member' },
	});

	// b loses the org key: it is stale.
	expect((await setRole(owner, orgId, bId, 'member')).statusCode).toBe(200);
	expect((await orgKeyOf(orgId)).stale).toBe(true);
	const recipients = [ownerId, aId, waitingId];

	const info = (await rekeyInfo(waiting, orgId)).json<Rekey>();
	expect(info).toMatchObject({ orphaned: false, stale: true });
	expect(info.recipients.map((r) => r.memberId).sort()).toEqual(
		[...recipients].sort()
	);

	// Without the current org key: no.
	const blind = await rekey(waiting, orgId, recipients);
	expect([blind.statusCode, blind.json().code]).toEqual([403, 'A-NATR']);
	// A team only the org wrap holds must change with the key.
	const lost = await rekey(a, orgId, recipients, { teams: [kept] });
	expect([lost.statusCode, lost.json()]).toEqual([
		409,
		expect.objectContaining({ code: 'T-LK', teamIds: [orgOnly] }),
	]);
	const unknown = await rekey(a, orgId, recipients, {
		teams: [kept, orgOnly, uuid7()],
	});
	expect(unknown.statusCode).toBe(400);
	expect((await orgKeyOf(orgId)).keyId).toBe(1);

	const done = await rekey(a, orgId, recipients, { teams: [kept, orgOnly] });
	expect(done.statusCode).toBe(204);
	expect(await orgKeyOf(orgId)).toMatchObject({ keyId: 2, stale: false });
	expect(await holders(orgId)).toEqual(
		recipients.map((m) => `${m}:2`).sort()
	);
	// The waiting admin's org_key request is answered by the new grant.
	expect(await prisma.keyRequest.count({ where: { kind: 'org_key' } })).toBe(
		0
	);
	const orgWraps = await prisma.teamKeyGrant.findMany({
		where: { granteeType: 'org' },
	});
	expect(orgWraps.map((w) => `${w.teamId}:${w.keyId}`).sort()).toEqual(
		[`${kept}:1`, `${orgOnly}:1`].sort()
	);
	expect(
		await prisma.keyRequest.findMany({
			where: { kind: 'team_org' },
			select: { teamId: true },
		})
	).toEqual([{ teamId: dropped }]);
	expect(
		(
			await prisma.auditEvent.findFirstOrThrow({
				where: { action: 'orgkey.rotate' },
			})
		).data
	).toEqual({ fromKeyId: 1, keyId: 2, orphaned: false });
});

test('rekey needs the key proof (K-PR)', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await prisma.orgKeyGrant.deleteMany({ where: { orgId } });
	await prisma.sessionKeyProof.deleteMany({
		where: { session: { userId: owner.id } },
	});
	const refused = await rekey(owner, orgId, [await memberId(orgId, owner)]);
	expect([refused.statusCode, refused.json().code]).toEqual([403, 'K-PR']);
	expect((await orgKeyOf(orgId)).keyId).toBe(1);
});

test('releaseAfter writes the audit event even when its cleanup fails', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	const member = {
		id: await memberId(orgId, owner),
		organizationId: orgId,
		userId: owner.id,
	};
	const spy = vi
		.spyOn(prisma, '$transaction')
		.mockRejectedValueOnce(new Error('boom'));
	try {
		await expect(
			releaseAfter(member, {
				action: 'member.remove',
				actorUserId: owner.id,
			})
		).rejects.toThrow('boom');
	} finally {
		spy.mockRestore();
	}
	expect(
		await prisma.auditEvent.count({
			where: { orgId, action: 'member.remove', targetId: member.id },
		})
	).toBe(1);
});

test('a stale rekey re-wraps every vault org grant (vaultOrgGrants, else RO-SET); the new holder opens the vault via org', async () => {
	const owner = await account('owner');
	const a = await account('a');
	const b = await account('b');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const aId = await join(owner, orgId, a, 'admin');
	const bId = await join(owner, orgId, b, 'admin');
	await setMembershipKey(a, orgId, pub(3));
	await setMembershipKey(b, orgId, pub(4));
	await grantOrgKeys(owner);
	const v1 = (await createOrgVault(owner, orgId)).json<{ id: string }>().id;
	const v2 = (await createOrgVault(owner, orgId)).json<{ id: string }>().id;
	await prisma.vault.update({ where: { id: v2 }, data: { keyVersion: 3 } });
	await prisma.vaultGrant.updateMany({
		where: { vaultId: v2 },
		data: { keyVersion: 3 },
	});
	expect((await setRole(owner, orgId, bId, 'member')).statusCode).toBe(200);
	const recipients = [ownerId, aId];

	const info = (await rekeyInfo(a, orgId)).json<
		Rekey & { vaults: unknown }
	>();
	expect(info.vaults).toEqual(
		[
			{ id: v1, keyVersion: 1 },
			{ id: v2, keyVersion: 3 },
		].sort((x, y) => (x.id < y.id ? -1 : 1))
	);
	const both = [
		{ id: v1, keyVersion: 1 },
		{ id: v2, keyVersion: 3 },
	];
	for (const vaults of [
		undefined,
		[both[0]],
		[...both, { id: uuid7(), keyVersion: 1 }],
		[both[0], { id: v2, keyVersion: 1 }],
		[...both, both[0]],
	]) {
		const refused = await rekey(a, orgId, recipients, { vaults });
		expect([refused.statusCode, refused.json().code]).toEqual([
			409,
			'RO-SET',
		]);
	}
	expect((await orgKeyOf(orgId)).keyId).toBe(1);

	const done = await rekey(a, orgId, recipients, { vaults: both });
	expect(done.statusCode).toBe(204);
	const orgGrants = await prisma.vaultGrant.findMany({
		where: { granteeType: 'org' },
	});
	expect(orgGrants.map((g) => g.envelope)).toEqual([REWRAP, REWRAP]);
	const sync = await api('GET', '/api/v1/sync', a);
	expect(
		sync
			.json<{ vaults: { id: string; via: string; grant: unknown }[] }>()
			.vaults.find((v) => v.id === v1)
	).toMatchObject({ via: 'org', grant: { envelope: REWRAP, keyVersion: 1 } });
	// Still to be rotated: b could open the old org key.
	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: v1 } })).keyStale
	).toBe(true);
});

test('a stale rekey during a vault rotation re-wraps the org grants of both live versions', async () => {
	const owner = await account('owner');
	const b = await account('b');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const bId = await join(owner, orgId, b, 'admin');
	await setMembershipKey(b, orgId, pub(4));
	await grantOrgKeys(owner);
	const v = (await createOrgVault(owner, orgId)).json<{ id: string }>().id;
	const started = await api('POST', `/api/v1/vaults/${v}/rotation`, owner, {
		fromVersion: 1,
		toVersion: 2,
		name: SEALED,
		link: SEALED,
		grants: [
			{ granteeType: 'member', granteeId: ownerId, role: 'manage' },
			{ granteeType: 'org', granteeId: orgId, role: 'manage' },
		].map((g) => ({ ...g, keyId: 1, envelope: WRAP })),
	});
	expect(started.statusCode).toBe(204);
	expect((await setRole(owner, orgId, bId, 'member')).statusCode).toBe(200);

	const info = (await rekeyInfo(owner, orgId)).json<
		Rekey & { vaults: unknown }
	>();
	const both = [
		{ id: v, keyVersion: 1 },
		{ id: v, keyVersion: 2 },
	];
	expect(info.vaults).toEqual(both);
	const refused = await rekey(owner, orgId, [ownerId], {
		vaults: [both[1]],
	});
	expect([refused.statusCode, refused.json().code]).toEqual([409, 'RO-SET']);
	expect(
		(await rekey(owner, orgId, [ownerId], { vaults: both })).statusCode
	).toBe(204);
	expect(
		(
			await prisma.vaultGrant.findMany({
				where: { granteeType: 'org' },
				orderBy: { keyVersion: 'asc' },
			})
		).map((g) => [g.keyVersion, g.envelope])
	).toEqual([
		[1, REWRAP],
		[2, REWRAP],
	]);
});

test('after an orphaned rekey a member who manages the vault through a team answers its vault_org request', async () => {
	const owner = await account('owner');
	const alice = await account('alice');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const aliceId = await join(owner, orgId, alice, 'member');
	await setMembershipKey(alice, orgId, pub(3));
	const teamId = await createTeam(owner, orgId);
	expect(
		(
			await api('POST', `/api/v1/teams/${teamId}/members`, owner, {
				memberId: aliceId,
			})
		).statusCode
	).toBe(204);
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: aliceId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	const vaultId = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	expect(
		(
			await api('POST', `/api/v1/vaults/${vaultId}/grants`, owner, {
				teamId,
				role: 'manage',
				keyVersion: 1,
				envelope: WRAP,
			})
		).statusCode
	).toBe(201);
	await prisma.orgKeyGrant.deleteMany({ where: { orgId } });
	expect(
		(await rekey(owner, orgId, [await memberId(orgId, owner)])).statusCode
	).toBe(204);

	const req = await prisma.keyRequest.findFirstOrThrow({
		where: { kind: 'vault_org', vaultId },
	});
	const listed = await api('GET', '/api/v1/key-requests', alice);
	expect(listed.json<{ id: string }[]>().map((r) => r.id)).toContain(req.id);
	const done = await api('POST', `/api/v1/key-requests/${req.id}`, alice, {
		envelope: REWRAP,
		orgKeyId: 2,
	});
	expect(done.statusCode).toBe(204);
	expect(
		(
			await prisma.vaultGrant.findFirstOrThrow({
				where: { vaultId, granteeType: 'org' },
			})
		).envelope
	).toBe(REWRAP);
});

test('wraps to the org key name the org key id they were made for: an old id is RO-VER (vault create, team create, team key, vault_org and team_org fulfilment)', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const teamId = await createTeam(owner, orgId);
	const vaultId = (await createOrgVault(owner, orgId)).json<{ id: string }>()
		.id;
	// The org key moves on to keyId 2 while clients still wrap to 1.
	await prisma.orgKeyGrant.deleteMany({ where: { orgId } });
	expect((await rekey(owner, orgId, [ownerId])).statusCode).toBe(204);
	const all = await prisma.team.findFirstOrThrow({
		where: { organizationId: orgId, kind: 'all' },
	});
	const teamGrants = (orgKeyId?: number) => [
		{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
		{
			granteeType: 'org',
			granteeId: orgId,
			envelope: WRAP,
			...(orgKeyId !== undefined && { orgKeyId }),
		},
	];
	const calls = (orgKeyId?: number) => [
		api('POST', '/api/v1/vaults', owner, {
			id: uuid7(),
			name: 'wv1.xc20p.AAAA.BBBB',
			keyVersion: 1,
			orgId,
			grant: { envelope: WRAP },
			orgGrant: {
				envelope: WRAP,
				...(orgKeyId !== undefined && { orgKeyId }),
			},
		}),
		api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
			id: uuid7(),
			name: 'Ops',
			key: { keyId: 1, publicKey: pub(7), grants: teamGrants(orgKeyId) },
		}),
		api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
			keyId: 1,
			publicKey: pub(8),
			grants: teamGrants(orgKeyId),
		}),
	];
	for (const response of await Promise.all(calls(1))) {
		expect([response.statusCode, response.json().code]).toEqual([
			409,
			'RO-VER',
		]);
	}
	for (const response of await Promise.all(calls(undefined))) {
		expect(response.statusCode).toBe(400);
	}
	const vaultOrg = await prisma.keyRequest.findFirstOrThrow({
		where: { kind: 'vault_org', vaultId },
	});
	const teamOrg = await prisma.keyRequest.findFirstOrThrow({
		where: { kind: 'team_org', teamId },
	});
	for (const req of [vaultOrg, teamOrg]) {
		const url = `/api/v1/key-requests/${req.id}`;
		const old = await api('POST', url, owner, {
			envelope: WRAP,
			orgKeyId: 1,
		});
		expect([old.statusCode, old.json().code]).toEqual([409, 'RO-VER']);
		const missing = await api('POST', url, owner, { envelope: WRAP });
		expect(missing.statusCode).toBe(400);
		expect(
			(await api('POST', url, owner, { envelope: WRAP, orgKeyId: 2 }))
				.statusCode
		).toBe(204);
	}
	for (const response of await Promise.all(calls(2))) {
		expect(response.statusCode).toBe(201);
	}
});

test('while the org key is stale no team key is wrapped to it (team create, PUT keys, team_org: RO-ORD); a stale rekey marks every team key with an org wrap stale, also one wrapped after the loss', async () => {
	const owner = await account('owner');
	const a = await account('a');
	const b = await account('b');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const aId = await join(owner, orgId, a, 'admin');
	const bId = await join(owner, orgId, b, 'admin');
	await setMembershipKey(a, orgId, pub(3));
	await setMembershipKey(b, orgId, pub(4));
	await grantOrgKeys(owner);
	const before = await createTeam(owner, orgId);
	// Its org wrap is still a request when the org key becomes stale.
	const after = await createTeam(owner, orgId);
	await prisma.teamKeyGrant.deleteMany({
		where: { teamId: after, granteeType: 'org' },
	});
	const request = await prisma.keyRequest.create({
		data: { orgId, kind: 'team_org', teamId: after, keyId: 1 },
	});
	const all = await prisma.team.findFirstOrThrow({
		where: { organizationId: orgId, kind: 'all' },
	});

	expect((await setRole(owner, orgId, bId, 'member')).statusCode).toBe(200);
	expect((await orgKeyOf(orgId)).stale).toBe(true);
	const teamKey = (teamId: string) =>
		prisma.teamKey.findUniqueOrThrow({ where: { teamId } });
	expect((await teamKey(before)).stale).toBe(true);
	expect((await teamKey(after)).stale).toBe(false);

	const fulfilled = await api(
		'POST',
		`/api/v1/key-requests/${request.id}`,
		owner,
		{ envelope: WRAP, orgKeyId: 1 }
	);
	expect([fulfilled.statusCode, fulfilled.json().code]).toEqual([
		409,
		'RO-ORD',
	]);
	expect(await prisma.keyRequest.count({ where: { id: request.id } })).toBe(
		1
	);
	const created = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Late',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect([created.statusCode, created.json().code]).toEqual([409, 'RO-ORD']);
	const set = await api('PUT', `/api/v1/teams/${all.id}/keys`, owner, {
		keyId: 1,
		publicKey: pub(7),
		grants: [
			{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
			{
				granteeType: 'org',
				granteeId: orgId,
				envelope: WRAP,
				orgKeyId: 1,
			},
		],
	});
	expect([set.statusCode, set.json().code]).toEqual([409, 'RO-ORD']);

	// One wrapped to the stale key before these checks existed.
	await prisma.teamKeyGrant.create({
		data: {
			teamId: after,
			granteeType: 'org',
			granteeId: orgId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	const done = await rekey(owner, orgId, [ownerId, aId], {
		teams: [before, after],
	});
	expect(done.statusCode).toBe(204);
	expect((await teamKey(before)).stale).toBe(true);
	expect((await teamKey(after)).stale).toBe(true);
});
