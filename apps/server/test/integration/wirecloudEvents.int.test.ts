import { afterAll, beforeEach, expect, test, vi } from 'vitest';

// WireCloud mode for this whole file: the fake runs before the app is loaded,
// since `globals.ts` reads the settings once.
const fake = await vi.hoisted(async () => {
	const { start } = await import('../helpers/fakeWireCloud');
	const started = await start();
	process.env.AUTH_MODE = 'wirecloud';
	process.env.WIRECLOUD_URL = started.url;
	process.env.WIRECLOUD_OIDC_CLIENT_ID = 'wirevault';
	process.env.WIRECLOUD_OIDC_CLIENT_SECRET = 'client-secret';
	return started;
});

// The snapshot's revocations, counted (the real function still runs).
vi.mock('../../src/services/WireCloudSyncService', async (importOriginal) => {
	const real =
		await importOriginal<
			typeof import('../../src/services/WireCloudSyncService')
		>();
	return { ...real, revokeMembership: vi.fn(real.revokeMembership) };
});

import { randomUUID } from 'node:crypto';
import { makeSignature } from 'better-auth/crypto';
import prisma from '../../src/database';
import { auth } from '../../src/lib/auth';
import { expireReadOnly } from '../../src/services/WireCloudEventService';
import { revokeMembership } from '../../src/services/WireCloudSyncService';
import { call } from '../helpers/app';
import { waitForStatement } from '../helpers/locks';
import {
	SEALED,
	WRAP,
	type Who,
	api,
	createOrgVault,
	grantOrgKeys,
	memberId,
	pub,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';
import {
	createServiceAccount,
	createToken,
	newToken,
	serviceCall,
	tokenSession,
} from '../helpers/serviceAccount';
import { proven, signInThrough } from '../helpers/wirecloudSignIn';

/// Events from WireCloud (phase 2e, task 4): `POST /wc/v1/events` with an
/// admin token from the fake, each event applied once and in order, and the
/// daily membership snapshot.

afterAll(() => fake.stop());

beforeEach(async () => {
	await resetDatabase();
	await prisma.externalRef.deleteMany();
	await prisma.wcEvent.deleteMany();
	await prisma.wcSequence.deleteMany();
});

const T1 = { id: 'team-1', name: 'Ops' };

type Company = {
	company: string;
	name: string;
	tool_role: string;
	teams: { id: string; name: string }[];
};
const co = (
	company: string,
	role = 'member',
	teams: Company['teams'] = []
): Company => ({ company, name: `Company ${company}`, tool_role: role, teams });

/// Signs `sub` in through the fake with these companies (and private
/// access, so that none is fine too); a session that passed the proof.
async function person(sub: string, ...memberships: Company[]): Promise<Who> {
	const signedIn = await signInThrough(fake, {
		sub,
		email: `${sub}@example.com`,
		name: sub,
		wc: { ver: 1, memberships, private_access: true },
	});
	expect(signedIn.location).toBe('/');
	const user = await userOf(sub);
	await proven(user.id);
	return { id: user.id, cookie: signedIn.cookie, name: sub };
}

const refOf = async (entityType: 'user' | 'org' | 'team', externalId: string) =>
	(
		await prisma.externalRef.findUniqueOrThrow({
			where: {
				entityType_issuer_externalId: {
					entityType,
					issuer: fake.url,
					externalId,
				},
			},
		})
	).localId;
const userOf = async (sub: string) =>
	prisma.user.findUniqueOrThrow({ where: { id: await refOf('user', sub) } });
const orgOf = (company: string) => refOf('org', company);
const teamOf = (team: string) => refOf('team', team);

const memberRow = (orgId: string, who: { id: string }) =>
	prisma.member.findUniqueOrThrow({
		where: {
			organizationId_userId: { organizationId: orgId, userId: who.id },
		},
	});
const inTeam = async (teamId: string, who: { id: string }) =>
	(await prisma.teamMember.count({ where: { teamId, userId: who.id } })) > 0;

/// What `lockOrg` runs: an event waits on it while a test holds the row.
const ORG_LOCK = 'FROM OrgKey WHERE orgId = % FOR UPDATE';

let sequence = 0;
type Event = { id: string; type: string; sequence: number } & Record<
	string,
	unknown
>;
const event = (type: string, fields: Record<string, unknown> = {}): Event => ({
	id: randomUUID(),
	type,
	sequence: ++sequence,
	at: new Date().toISOString(),
	...fields,
});

async function post(events: unknown[], token?: string) {
	return call('POST', '/wc/v1/events', {
		payload: { events },
		headers: {
			authorization: `Bearer ${token ?? (await fake.adminToken(['events:write']))}`,
		},
	});
}
async function deliver(...events: Event[]) {
	const response = await post(events);
	expect(response.statusCode).toBe(200);
	return response.json<{
		applied: number;
		ignored: number;
		rejected: number;
	}>();
}

/// The audit actions of a WireCloud event, sorted: no actor, `source:
/// 'wirecloud'`.
async function auditsOf(eventId: string) {
	const events = await prisma.auditEvent.findMany({
		where: { data: { path: '$.eventId', equals: eventId } },
	});
	for (const e of events) {
		expect(e.actorUserId).toBeNull();
		expect(e.data).toMatchObject({ source: 'wirecloud', eventId });
	}
	return events.map((e) => e.action).sort();
}

/// The first key of a team, by `who`: their own wrap and the org wrap.
async function setTeamKey(who: Who, orgId: string, teamId: string) {
	const response = await api('PUT', `/api/v1/teams/${teamId}/keys`, who, {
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
	});
	expect(response.statusCode).toBe(201);
}

test('membership.revoked makes the membership dormant', async () => {
	await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1'));
	const orgId = await orgOf('c1');

	const e = event('membership.revoked', { company: 'c1', account: 'bob' });
	expect(await deliver(e)).toEqual({ applied: 1, ignored: 0, rejected: 0 });

	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
	expect(await auditsOf(e.id)).toContain('member.dormant');
});

/// Alice's private item shared with bob through their org c1 (rows as the
/// routes write them).
async function sharedPrivateItem(alice: Who, bob: Who) {
	const vaultId = uuid7();
	const itemId = uuid7();
	await prisma.vault.create({
		data: { id: vaultId, ownerUserId: alice.id, name: SEALED },
	});
	await prisma.item.create({
		data: {
			id: itemId,
			vaultId,
			itemKey: SEALED,
			vaultKeyVersion: 1,
			schemaVersion: 1,
			data: SEALED,
		},
	});
	await prisma.itemGrant.create({
		data: {
			itemId,
			granteeType: 'user',
			granteeId: bob.id,
			granteeKeyId: 1,
			role: 'read',
			keyVersion: 1,
			envelope: 'wv1.x25519a-xc20p.AAAA.BBBB.CCCC',
			senderType: 'user',
			senderKeyId: 1,
			createdBy: alice.id,
		},
	});
	return itemId;
}
const sharedIds = async (who: Who) =>
	(await api('GET', '/api/v1/sync', who))
		.json<{ shared: { id: string }[] }>()
		.shared.map((s) => s.id);
const keyStale = async (itemId: string) =>
	(await prisma.item.findUniqueOrThrow({ where: { id: itemId } })).keyStale;

test('membership.revoked and org.deleted end a private item grant through the org and mark the item', async () => {
	const alice = await person('alice', co('c1', 'owner'), co('c2', 'owner'));
	const bob = await person('bob', co('c1'), co('c2'));
	const itemId = await sharedPrivateItem(alice, bob);
	expect(await sharedIds(bob)).toEqual([itemId]);

	// Bob leaves c1 but still shares c2: access stays, the item is marked.
	await deliver(
		event('membership.revoked', { company: 'c1', account: 'bob' })
	);
	expect(await keyStale(itemId)).toBe(true);
	expect(await sharedIds(bob)).toEqual([itemId]);

	// c2 goes: nothing shared any more.
	await prisma.item.update({
		where: { id: itemId },
		data: { keyStale: false },
	});
	await deliver(event('org.deleted', { company: 'c2' }));
	expect(await keyStale(itemId)).toBe(true);
	expect(await sharedIds(bob)).toEqual([]);
});

test('membership.role_changed aligns the role, also of the last owner', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');

	const e = event('membership.role_changed', {
		company: 'c1',
		account: 'alice',
		role: 'member',
	});
	expect((await deliver(e)).applied).toBe(1);

	expect((await memberRow(orgId, alice)).role).toBe('member');
	expect(await auditsOf(e.id)).toEqual(['member.role.update']);
});

test('team.deleted makes the team dormant: everyone leaves, grants stay', async () => {
	const alice = await person('alice', co('c1', 'owner', [T1]));
	const bob = await person('bob', co('c1', 'member', [T1]));
	const orgId = await orgOf('c1');
	const t1 = await teamOf(T1.id);
	await setKeys(alice, orgId);
	await setTeamKey(alice, orgId, t1);
	const created = await createOrgVault(alice, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	await prisma.vaultGrant.create({
		data: {
			vaultId,
			granteeType: 'team',
			granteeId: t1,
			role: 'read',
			keyVersion: 1,
			envelope: WRAP,
		},
	});

	const e = event('team.deleted', { company: 'c1', team: T1.id });
	expect((await deliver(e)).applied).toBe(1);

	const team = await prisma.team.findUniqueOrThrow({ where: { id: t1 } });
	expect(team.dormantAt).not.toBeNull();
	expect(await inTeam(t1, alice)).toBe(false);
	expect(await inTeam(t1, bob)).toBe(false);
	expect(await prisma.teamKeyGrant.count({ where: { teamId: t1 } })).toBe(2);
	expect(
		await prisma.vaultGrant.count({
			where: { granteeType: 'team', granteeId: t1 },
		})
	).toBe(1);
	expect(await auditsOf(e.id)).toContain('team.dormant');
	const teams = await api('GET', `/api/v1/orgs/${orgId}/teams`, alice);
	expect(teams.json<{ id: string }[]>().map((t) => t.id)).not.toContain(t1);
});

test('a vault shared with a deleted team rotates without it', async () => {
	const alice = await person('alice', co('c1', 'owner', [T1]));
	const orgId = await orgOf('c1');
	const t1 = await teamOf(T1.id);
	await setKeys(alice, orgId);
	await setTeamKey(alice, orgId, t1);
	const created = await createOrgVault(alice, orgId);
	const vaultId = created.json<{ id: string }>().id;
	// A `manage` grant of the team, whose key turns stale on deletion.
	await prisma.vaultGrant.create({
		data: {
			vaultId,
			granteeType: 'team',
			granteeId: t1,
			role: 'manage',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	await deliver(event('team.deleted', { company: 'c1', team: T1.id }));
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId: t1 } }))
			.stale
	).toBe(true);

	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, alice);
	expect(info.statusCode).toBe(200);
	type Recipient = {
		granteeType: string;
		granteeId: string;
		role: string;
		keyId: number;
	};
	const recipients = info.json<{ recipients: Recipient[] }>().recipients;
	expect(recipients.map((r) => r.granteeType).sort()).toEqual([
		'member',
		'org',
	]);
	const started = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		alice,
		{
			fromVersion: 1,
			toVersion: 2,
			name: SEALED,
			link: SEALED,
			grants: recipients.map((r) => ({
				granteeType: r.granteeType,
				granteeId: r.granteeId,
				role: r.role,
				keyId: r.keyId,
				envelope: WRAP,
			})),
		}
	);
	expect(started.statusCode).toBe(204);
	const completed = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/complete`,
		alice,
		{ toVersion: 2 }
	);
	expect(completed.statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.count({
			where: { granteeType: 'team', granteeId: t1 },
		})
	).toBe(0);
	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } }))
			.keyStale
	).toBe(false);
});

test('team.member_added creates the team and adds an active member only', async () => {
	await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1'));
	const carol = await person('carol', co('c1'));
	await deliver(
		event('membership.revoked', { company: 'c1', account: 'carol' })
	);

	const added = (account: string) =>
		event('team.member_added', {
			company: 'c1',
			account,
			team: 'team-9',
			team_name: 'New',
		});
	const e = added('bob');
	expect((await deliver(e, added('carol'))).applied).toBe(2);

	const t9 = await teamOf('team-9');
	expect(
		await prisma.team.findUniqueOrThrow({ where: { id: t9 } })
	).toMatchObject({ name: 'New', organizationId: await orgOf('c1') });
	expect(await inTeam(t9, bob)).toBe(true);
	expect(await inTeam(t9, carol)).toBe(false);
	expect(await auditsOf(e.id)).toEqual(['team.create', 'team.member.add']);
});

test('team.member_removed takes the member out of the team', async () => {
	await person('alice', co('c1', 'owner', [T1]));
	const bob = await person('bob', co('c1', 'member', [T1]));
	const t1 = await teamOf(T1.id);

	const e = event('team.member_removed', {
		company: 'c1',
		account: 'bob',
		team: T1.id,
	});
	expect((await deliver(e)).applied).toBe(1);

	expect(await inTeam(t1, bob)).toBe(false);
	expect(await auditsOf(e.id)).toEqual(['team.member.remove']);
});

test('org.deleted makes every membership dormant, the org stays', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1'));
	const orgId = await orgOf('c1');

	const e = event('org.deleted', { company: 'c1' });
	expect((await deliver(e)).applied).toBe(1);

	expect((await memberRow(orgId, alice)).dormantAt).not.toBeNull();
	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
	expect(await prisma.organization.count({ where: { id: orgId } })).toBe(1);
	expect(await auditsOf(e.id)).toEqual(['member.dormant', 'member.dormant']);
});

test('account.suspended deletes sessions', async () => {
	const bob = await person('bob', co('c1', 'owner'), co('c2'));
	expect((await api('GET', '/api/v1/sync', bob)).statusCode).toBe(200);

	const e = event('account.suspended', { account: 'bob' });
	expect((await deliver(e)).applied).toBe(1);

	expect(await prisma.session.count({ where: { userId: bob.id } })).toBe(0);
	expect((await api('GET', '/api/v1/sync', bob)).statusCode).toBe(401);
	for (const company of ['c1', 'c2']) {
		expect(
			(await memberRow(await orgOf(company), bob)).dormantAt
		).not.toBeNull();
	}
	expect(await auditsOf(e.id)).toEqual([
		'member.dormant',
		'member.dormant',
		'session.revoke',
	]);
});

test('account.suspended decides on what committed while it waited for the org lock', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1', 'admin'));
	await setMembershipKey(bob, orgId);
	const bobId = await memberId(orgId, bob);
	expect(await prisma.orgKeyGrant.count({ where: { memberId: bobId } })).toBe(
		0
	);

	// Bob gets the org key while the event waits on the org lock.
	let delivered: ReturnType<typeof deliver> | undefined;
	await prisma.$transaction(async (tx) => {
		await tx.$queryRaw`SELECT keyId FROM OrgKey WHERE orgId = ${orgId} FOR UPDATE`;
		await tx.orgKeyGrant.create({
			data: { orgId, memberId: bobId, keyId: 1, envelope: WRAP },
		});
		delivered = deliver(event('account.suspended', { account: 'bob' }));
		await waitForStatement(tx, ORG_LOCK);
	});
	expect((await delivered!).applied).toBe(1);

	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
	// A key holder lost access: the org key must be replaced.
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
});

test('account.suspended reads the memberships after the org lock: one woken meanwhile becomes dormant', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1'));
	const bobId = await memberId(orgId, bob);
	await prisma.member.update({
		where: { id: bobId },
		data: { dormantAt: new Date() },
	});

	// A sign-in wakes Bob while the event waits on the org lock.
	let delivered: ReturnType<typeof deliver> | undefined;
	await prisma.$transaction(async (tx) => {
		await tx.$queryRaw`SELECT keyId FROM OrgKey WHERE orgId = ${orgId} FOR UPDATE`;
		await tx.member.update({
			where: { id: bobId },
			data: { dormantAt: null },
		});
		delivered = deliver(event('account.suspended', { account: 'bob' }));
		await waitForStatement(tx, ORG_LOCK);
	});
	expect((await delivered!).applied).toBe(1);

	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
});

test('account.deleted keeps the account and memberships outside WireCloud', async () => {
	const bob = await person('bob', co('c1'));
	// An organisation WireCloud does not manage (no ref).
	const local = await prisma.organization.create({
		data: {
			id: randomUUID(),
			name: 'Local',
			slug: `local-${randomUUID()}`,
			createdAt: new Date(),
		},
	});
	await prisma.member.create({
		data: {
			id: randomUUID(),
			organizationId: local.id,
			userId: bob.id,
			role: 'owner',
			createdAt: new Date(),
		},
	});

	expect(
		(await deliver(event('account.deleted', { account: 'bob' }))).applied
	).toBe(1);

	expect(await prisma.user.count({ where: { id: bob.id } })).toBe(1);
	expect((await memberRow(await orgOf('c1'), bob)).dormantAt).not.toBeNull();
	expect((await memberRow(local.id, bob)).dormantAt).toBeNull();
	expect(await prisma.session.count({ where: { userId: bob.id } })).toBe(0);
});

test('org.suspended and org.resumed set and clear the suspension of an org or an account', async () => {
	const bob = await person('bob', co('c1'));
	const orgId = await orgOf('c1');
	const suspended = async (where: { orgId: string } | { userId: string }) =>
		(await prisma.wcPlan.findUnique({ where }))?.suspendedAt ?? null;

	const org = event('org.suspended', { company: 'c1' });
	const own = event('org.suspended', { account: 'bob' });
	expect((await deliver(org, own)).applied).toBe(2);
	expect(await suspended({ orgId })).not.toBeNull();
	expect(await suspended({ userId: bob.id })).not.toBeNull();
	expect(await auditsOf(org.id)).toEqual(['org.suspend']);
	expect(await auditsOf(own.id)).toEqual(['account.suspend']);

	const orgBack = event('org.resumed', { company: 'c1' });
	const ownBack = event('org.resumed', { account: 'bob' });
	expect((await deliver(orgBack, ownBack)).applied).toBe(2);
	expect(await suspended({ orgId })).toBeNull();
	expect(await suspended({ userId: bob.id })).toBeNull();
	expect(await auditsOf(orgBack.id)).toEqual(['org.resume']);
	expect(await auditsOf(ownBack.id)).toEqual(['account.resume']);
});

test('membership.snapshot makes unlisted members dormant, aligns roles and sets plans', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1', 'admin'));
	const carol = await person('carol', co('c1'));
	const orgId = await orgOf('c1');

	const e = event('membership.snapshot', {
		memberships: [
			{ company: 'c1', account: 'alice', role: 'owner' },
			{ company: 'c1', account: 'bob', role: 'member' },
			// Not here yet: not created.
			{ company: 'c1', account: 'dave', role: 'member' },
		],
		companies: [
			{ company: 'c1', plan: { key: 'pro', limits: { members: 9 } } },
		],
		private_accounts: ['carol'],
	});
	expect(await deliver(e)).toEqual({ applied: 1, ignored: 0, rejected: 0 });

	expect(await memberRow(orgId, alice)).toMatchObject({
		role: 'owner',
		dormantAt: null,
	});
	expect(await memberRow(orgId, bob)).toMatchObject({
		role: 'member',
		dormantAt: null,
	});
	expect((await memberRow(orgId, carol)).dormantAt).not.toBeNull();
	expect(await prisma.user.count()).toBe(3);
	expect(
		await prisma.wcPlan.findUniqueOrThrow({ where: { orgId } })
	).toMatchObject({ planKey: 'pro', limits: { members: 9 } });
	expect(await auditsOf(e.id)).toEqual([
		'member.dormant',
		'member.role.update',
		'org.plan.update',
	]);
});

test('snapshot skips suspended orgs and service accounts', async () => {
	const alice = await person('alice', co('c1', 'owner'), co('c2', 'owner'));
	const c1 = await orgOf('c1');
	const c2 = await orgOf('c2');
	await deliver(event('org.suspended', { company: 'c2' }));
	const service = await prisma.user.create({
		data: {
			id: randomUUID(),
			name: 'Provisioner',
			email: 'provisioner@example.com',
			serviceOrgId: c1,
		},
	});
	await prisma.member.create({
		data: {
			id: randomUUID(),
			organizationId: c1,
			userId: service.id,
			role: 'member',
			createdAt: new Date(),
		},
	});

	expect(
		(
			await deliver(
				event('membership.snapshot', {
					memberships: [
						{ company: 'c1', account: 'alice', role: 'owner' },
					],
				})
			)
		).applied
	).toBe(1);

	expect((await memberRow(c1, alice)).dormantAt).toBeNull();
	expect((await memberRow(c2, alice)).dormantAt).toBeNull();
	expect((await memberRow(c1, service)).dormantAt).toBeNull();
});

test('a snapshot leaves a long-dormant plain member alone', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const carol = await person('carol', co('c1'));
	const orgId = await orgOf('c1');
	const dormantAt = new Date(Date.now() - 400 * DAY);
	await prisma.member.update({
		where: {
			organizationId_userId: { organizationId: orgId, userId: carol.id },
		},
		data: { dormantAt },
	});
	vi.mocked(revokeMembership).mockClear();

	await deliver(
		event('membership.snapshot', {
			memberships: [{ company: 'c1', account: 'alice', role: 'owner' }],
		})
	);

	const visited = vi.mocked(revokeMembership).mock.calls;
	expect(visited.map(([, member]) => member.userId)).toEqual([]);
	expect((await memberRow(orgId, carol)).dormantAt).toEqual(dormantAt);
	expect((await memberRow(orgId, alice)).dormantAt).toBeNull();
});

test('automation accounts are local: the snapshot, the read-only end and org.resumed leave them', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const service = await createServiceAccount(alice, orgId);
	const token = newToken();
	expect(
		(await createToken(alice, orgId, service.id, token.body)).statusCode
	).toBe(201);
	const opened = await tokenSession(token.signIn);
	const session = opened.json<{ token: string }>().token;
	const synced = async () =>
		(await serviceCall(session, 'GET', '/api/v1/sync')).statusCode;

	await deliver(
		event('membership.snapshot', {
			memberships: [{ company: 'c1', account: 'alice', role: 'owner' }],
		})
	);
	await deliver(event('org.suspended', { company: 'c1' }));
	expect(await expireReadOnly(new Date(Date.now() + 31 * DAY))).toBe(1);
	expect((await memberRow(orgId, alice)).dormantAt).not.toBeNull();
	await deliver(event('org.resumed', { company: 'c1' }));

	// The read-only end is temporary: alice's token and the key stay.
	expect((await memberRow(orgId, service)).dormantAt).toBeNull();
	expect(
		await prisma.serviceToken.findUniqueOrThrow({ where: { id: token.id } })
	).toMatchObject({ revokedAt: null });
	expect(
		await prisma.userKeys.findUniqueOrThrow({
			where: { userId: service.id },
		})
	).toMatchObject({ keyExposedAt: null });
	expect(await synced()).toBe(200);

	// The org goes for good after alice went dormant: her token ends.
	await deliver(event('org.deleted', { company: 'c1' }));
	expect(
		await prisma.serviceToken.findUniqueOrThrow({ where: { id: token.id } })
	).toMatchObject({ revokedAt: expect.any(Date) });
});

test('the snapshot is answered before the read-only end has run', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	await deliver(event('org.suspended', { company: 'c1' }));
	await prisma.wcPlan.update({
		where: { orgId },
		data: { suspendedAt: new Date(Date.now() - 31 * DAY) },
	});
	// The end of the read-only time waits for the plan row; the snapshot only
	// reads it.
	let release!: () => void;
	let locked!: () => void;
	const held = new Promise<void>((resolve) => (locked = resolve));
	const holding = prisma.$transaction(
		async (tx) => {
			await tx.$queryRaw`SELECT orgId FROM WcPlan WHERE orgId = ${orgId} FOR UPDATE`;
			locked();
			await new Promise<void>((resolve) => (release = resolve));
		},
		{ timeout: 60_000 }
	);
	await held;
	try {
		await deliver(event('membership.snapshot', { memberships: [] }));
		expect((await memberRow(orgId, alice)).dormantAt).toBeNull();
	} finally {
		release();
		await holding;
	}
	await vi.waitFor(async () =>
		expect((await memberRow(orgId, alice)).dormantAt).not.toBeNull()
	);
});

test('a revoked admin ends the automation tokens they made; a suspended one does not', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1', 'admin'));
	const carol = await person('carol', co('c1', 'admin'));
	const service = await createServiceAccount(alice, orgId);
	const tokenOf = async (who: Who) => {
		const token = newToken();
		expect(
			(await createToken(who, orgId, service.id, token.body)).statusCode
		).toBe(201);
		return token.id;
	};
	const ofBob = await tokenOf(bob);
	const ofCarol = await tokenOf(carol);
	const revokedAt = async (id: string) =>
		(await prisma.serviceToken.findUniqueOrThrow({ where: { id } }))
			.revokedAt;

	await deliver(event('account.suspended', { account: 'bob' }));
	await deliver(
		event('membership.revoked', { company: 'c1', account: 'carol' })
	);

	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
	expect(await revokedAt(ofBob)).toBeNull();
	expect(await revokedAt(ofCarol)).not.toBeNull();

	// Deleted after the suspension: bob has left for good.
	await deliver(event('account.deleted', { account: 'bob' }));
	expect(await revokedAt(ofBob)).not.toBeNull();
});

test('a snapshot that leaves out a suspended admin ends the automation tokens they made', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1', 'admin'));
	const service = await createServiceAccount(alice, orgId);
	const token = newToken();
	expect(
		(await createToken(bob, orgId, service.id, token.body)).statusCode
	).toBe(201);
	const revokedAt = async () =>
		(
			await prisma.serviceToken.findUniqueOrThrow({
				where: { id: token.id },
			})
		).revokedAt;

	await deliver(event('account.suspended', { account: 'bob' }));
	expect(await revokedAt()).toBeNull();

	await deliver(
		event('membership.snapshot', {
			memberships: [{ company: 'c1', account: 'alice', role: 'owner' }],
		})
	);
	expect(await revokedAt()).not.toBeNull();
});

test('same id twice is ignored', async () => {
	await person('alice', co('c1', 'owner'));
	await person('bob', co('c1'));
	const e = event('membership.revoked', { company: 'c1', account: 'bob' });

	expect(await deliver(e, e)).toEqual({
		applied: 1,
		ignored: 1,
		rejected: 0,
	});
	expect(await deliver(e)).toEqual({ applied: 0, ignored: 1, rejected: 0 });
	expect(await auditsOf(e.id)).toEqual(['member.dormant']);
});

test('a concurrent redelivery of the same event is ignored', async () => {
	await person('alice', co('c1', 'owner'));
	await person('bob', co('c1'));
	const e = event('membership.revoked', { company: 'c1', account: 'bob' });
	const bad = event('membership.revoked', { company: 'c1' });

	const responses = await Promise.all(
		Array.from({ length: 3 }, () => post([e, bad]))
	);

	expect(responses.map((r) => r.statusCode)).toEqual([200, 200, 200]);
	const total = (key: 'applied' | 'ignored' | 'rejected') =>
		responses.reduce(
			(n, r) => n + r.json<Record<string, number>>()[key],
			0
		);
	expect([total('applied'), total('ignored'), total('rejected')]).toEqual([
		1, 4, 1,
	]);
	expect(await auditsOf(e.id)).toEqual(['member.dormant']);
});

test('account and snapshot scopes keep their own sequence', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1'));
	const orgId = await orgOf('c1');
	const sequenceOf = async (scope: string) =>
		(await prisma.wcSequence.findUniqueOrThrow({ where: { scope } }))
			.sequence;

	// `org.suspended` of an account shares the scope with `account.*`.
	const own = event('org.suspended', { account: 'bob', sequence: 20 });
	const older = event('account.suspended', { account: 'bob', sequence: 19 });
	// A company's scope counts on its own.
	const company = event('membership.role_changed', {
		company: 'c1',
		account: 'alice',
		role: 'admin',
		sequence: 2,
	});
	expect(await deliver(own, older, company)).toEqual({
		applied: 2,
		ignored: 1,
		rejected: 0,
	});
	expect(await sequenceOf('account:bob')).toBe(20n);
	expect(await sequenceOf('company:c1')).toBe(2n);
	expect(await prisma.session.count({ where: { userId: bob.id } })).toBe(1);

	const snapshot = event('membership.snapshot', {
		sequence: 5,
		memberships: [
			{ company: 'c1', account: 'alice', role: 'admin' },
			{ company: 'c1', account: 'bob', role: 'member' },
		],
	});
	const stale = event('membership.snapshot', {
		sequence: 4,
		memberships: [{ company: 'c1', account: 'alice', role: 'admin' }],
	});
	expect(await deliver(snapshot, stale)).toEqual({
		applied: 1,
		ignored: 1,
		rejected: 0,
	});
	expect(await sequenceOf('snapshot')).toBe(5n);
	expect((await memberRow(orgId, bob)).dormantAt).toBeNull();
	expect((await memberRow(orgId, alice)).role).toBe('admin');
	expect(await prisma.wcEvent.count({ where: { id: stale.id } })).toBe(0);
});

test('lower sequence is ignored', async () => {
	const alice = await person('alice', co('c1', 'owner'), co('c2', 'owner'));
	const later = event('membership.role_changed', {
		company: 'c1',
		account: 'alice',
		role: 'admin',
		sequence: 10,
	});
	const earlier = event('membership.role_changed', {
		company: 'c1',
		account: 'alice',
		role: 'member',
		sequence: 9,
	});
	// Another company has its own sequence.
	const other = event('membership.role_changed', {
		company: 'c2',
		account: 'alice',
		role: 'member',
		sequence: 3,
	});

	expect(await deliver(later, earlier, other)).toEqual({
		applied: 2,
		ignored: 1,
		rejected: 0,
	});
	expect((await memberRow(await orgOf('c1'), alice)).role).toBe('admin');
	expect((await memberRow(await orgOf('c2'), alice)).role).toBe('member');
});

test('unknown type and missing field are rejected and acknowledged', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const broken = [
		event('membership.vanished', { company: 'c1', account: 'alice' }),
		event('membership.revoked', { company: 'c1' }),
		event('membership.role_changed', {
			company: 'c1',
			account: 'alice',
			role: 'boss',
		}),
		event('membership.snapshot', {
			memberships: [{ company: 'c1', account: 'alice', role: 'boss' }],
		}),
	];

	expect(await deliver(...broken)).toEqual({
		applied: 0,
		ignored: 0,
		rejected: 4,
	});
	expect(
		await prisma.wcEvent.count({
			where: { id: { in: broken.map((e) => e.id) } },
		})
	).toBe(4);
	expect((await memberRow(await orgOf('c1'), alice)).dormantAt).toBeNull();
	expect(await deliver(...broken)).toEqual({
		applied: 0,
		ignored: 4,
		rejected: 0,
	});
});

test('malformed fields are rejected, the rest of the batch applies', async () => {
	await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1'));
	const valid = event('membership.revoked', {
		company: 'c1',
		account: 'bob',
	});
	const stored = [
		event('membership.role_changed', {
			company: 'c1',
			account: 'alice',
			role: 'x'.repeat(40),
		}),
		event('membership.revoked', { company: null, account: 'alice' }),
		event('membership.revoked', {
			company: 'c1',
			account: 'alice',
			sequence: -1,
		}),
		event('x'.repeat(60), { company: 'c1' }),
		event('membership.snapshot', { memberships: null }),
	];
	// Without an id: counted, not stored.
	const anonymous = { ...event('org.deleted', { company: 'c1' }), id: null };

	expect(await deliver(valid, ...stored, anonymous as never)).toEqual({
		applied: 1,
		ignored: 0,
		rejected: 6,
	});
	expect((await memberRow(await orgOf('c1'), bob)).dormantAt).not.toBeNull();
	expect(
		(await memberRow(await orgOf('c1'), await userOf('alice'))).dormantAt
	).toBeNull();
	expect(await prisma.wcEvent.count()).toBe(1 + stored.length);
});

test('org.suspended with an account and a malformed company is rejected', async () => {
	const alice = await person('alice');
	const e = event('org.suspended', { company: 42, account: 'alice' });

	expect(await deliver(e)).toEqual({ applied: 0, ignored: 0, rejected: 1 });
	expect(await prisma.wcPlan.count({ where: { userId: alice.id } })).toBe(0);
});

test('unknown target is ignored, its id and sequence are kept', async () => {
	const e = event('membership.revoked', {
		company: 'elsewhere',
		account: 'nobody',
	});
	expect(await deliver(e)).toEqual({ applied: 0, ignored: 1, rejected: 0 });
	expect(await prisma.wcEvent.count({ where: { id: e.id } })).toBe(1);
	expect(
		await prisma.wcSequence.findUnique({
			where: { scope: 'company:elsewhere' },
		})
	).toEqual({ scope: 'company:elsewhere', sequence: BigInt(e.sequence) });
});

test('user token or wrong typ is 401, missing scope is 403', async () => {
	const events = [event('org.deleted', { company: 'c1' })];
	const unauthenticated = await call('POST', '/wc/v1/events', {
		payload: { events },
	});
	expect(unauthenticated.statusCode).toBe(401);
	// A user token has `typ: JWT`.
	for (const token of [
		await fake.adminToken(['events:write'], { typ: 'JWT' }),
		await fake.adminToken(['events:write'], {
			audience: 'https://other.example.com',
		}),
		'not-a-token',
	]) {
		expect((await post(events, token)).statusCode).toBe(401);
	}
	const unscoped = await post(events, await fake.adminToken(['orgs:write']));
	expect(unscoped.statusCode).toBe(403);
	expect(await prisma.wcEvent.count()).toBe(0);
});

test('revoked sole key holder: existing session loses access at once, wraps stay', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1', 'admin', [T1]));
	const bobId = await memberId(orgId, bob);
	const membershipKey = await api(
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key`,
		bob,
		{ keyId: 1, publicKey: pub(4), privateWrap: WRAP }
	);
	expect(membershipKey.statusCode).toBe(201);
	const t1 = await teamOf(T1.id);
	// Bob sets the key of T1: his wrap and the org wrap, nobody else's.
	await setTeamKey(bob, orgId, t1);
	type Listed = { id: string; keyHeldByActive?: boolean };
	const listed = async (who: Who) =>
		(await api('GET', `/api/v1/orgs/${orgId}/teams`, who))
			.json<Listed[]>()
			.find((t) => t.id === t1);
	expect((await listed(alice))?.keyHeldByActive).toBe(true);
	const before = await api('GET', '/api/v1/sync', bob);
	expect(
		before.json<{ orgs: { id: string }[] }>().orgs.map((o) => o.id)
	).toContain(orgId);

	await deliver(
		event('membership.revoked', { company: 'c1', account: 'bob' })
	);

	// The same session, at once.
	const sync = await api('GET', '/api/v1/sync', bob);
	expect(sync.statusCode).toBe(200);
	expect(
		sync.json<{ orgs: { id: string }[] }>().orgs.map((o) => o.id)
	).not.toContain(orgId);
	expect(
		(await api('GET', `/api/v1/orgs/${orgId}/teams`, bob)).statusCode
	).toBe(404);
	expect(
		(await api('GET', `/api/v1/teams/${t1}/members`, bob)).statusCode
	).toBe(404);
	expect((await api('GET', '/api/v1/key-requests', bob)).json()).toEqual([]);
	// The wraps are still there, the org's managers see nobody holds it.
	expect(
		await prisma.teamKeyGrant.count({
			where: { teamId: t1, granteeId: bobId },
		})
	).toBe(1);
	expect((await listed(alice))?.keyHeldByActive).toBe(false);
});

test('a dormant member cannot fulfil the key request of another', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1', 'admin'));
	await setMembershipKey(bob, orgId, pub(4));
	await grantOrgKeys(alice);
	await deliver(
		event('membership.revoked', { company: 'c1', account: 'bob' })
	);
	const carol = await person('carol', co('c1', 'admin'));
	await setMembershipKey(carol, orgId, pub(5));
	const request = await prisma.keyRequest.findFirstOrThrow({
		where: { orgId, memberId: await memberId(orgId, carol) },
	});

	const fulfilled = await api(
		'POST',
		`/api/v1/key-requests/${request.id}`,
		bob,
		{ envelope: WRAP }
	);
	expect([fulfilled.statusCode, fulfilled.json().code]).toEqual([
		404,
		'KR-NF',
	]);
	expect(await prisma.keyRequest.count({ where: { id: request.id } })).toBe(
		1
	);
	expect(
		await prisma.orgKeyGrant.count({
			where: { memberId: await memberId(orgId, carol) },
		})
	).toBe(0);
});

test(
	'snapshot with 5000 memberships finishes',
	{ timeout: 600_000 },
	async () => {
		const alice = await person('alice', co('c1', 'owner'));
		const orgId = await orgOf('c1');
		const users = Array.from({ length: 5000 }, (_, i) => ({
			id: randomUUID(),
			sub: `u${i}`,
		}));
		await prisma.user.createMany({
			data: users.map((u) => ({
				id: u.id,
				name: u.sub,
				email: `${u.sub}@example.com`,
			})),
		});
		await prisma.externalRef.createMany({
			data: users.map((u) => ({
				entityType: 'user',
				localId: u.id,
				issuer: fake.url,
				externalId: u.sub,
			})),
		});
		await prisma.member.createMany({
			data: users.map((u) => ({
				id: randomUUID(),
				organizationId: orgId,
				userId: u.id,
				role: 'member',
				createdAt: new Date(),
			})),
		});
		// Every tenth is missing (dormant), every tenth plus one an admin; 500
		// accounts not here yet make it 5000 rows plus alice.
		const memberships = [
			{ company: 'c1', account: 'alice', role: 'owner' },
			...users.flatMap((u, i) =>
				i % 10 === 0
					? []
					: [
							{
								company: 'c1',
								account: u.sub,
								role: i % 10 === 1 ? 'admin' : 'member',
							},
						]
			),
			...Array.from({ length: 500 }, (_, i) => ({
				company: 'c1',
				account: `new${i}`,
				role: 'member',
			})),
		];

		const started = performance.now();
		const result = await deliver(
			event('membership.snapshot', { memberships })
		);
		const seconds = (performance.now() - started) / 1000;
		if (process.env.DEBUG) {
			process.stdout.write(
				`snapshot of ${memberships.length} rows: ${seconds.toFixed(1)} s\n`
			);
		}

		expect(result.applied).toBe(1);
		const count = (where: object) =>
			prisma.member.count({ where: { organizationId: orgId, ...where } });
		expect(await count({ dormantAt: { not: null } })).toBe(500);
		expect(await count({ dormantAt: null, role: 'admin' })).toBe(500);
		expect(await count({ dormantAt: null, role: 'member' })).toBe(4000);
		expect((await memberRow(orgId, alice)).role).toBe('owner');
		expect(await prisma.user.count()).toBe(5001);
	}
);

test('failure mid-batch answers 500 and a retry applies the rest once', async () => {
	await person('alice', co('c1', 'owner'));
	const bob = await person('bob', co('c1'));
	const carol = await person('carol', co('c1'));
	const orgId = await orgOf('c1');
	const batch = [
		event('membership.revoked', { company: 'c1', account: 'bob' }),
		event('membership.revoked', { company: 'c1', account: 'carol' }),
		// Later than a booking end, which would wake them.
		event('org.suspended', {
			company: 'c1',
			at: new Date(Date.now() + 120_000).toISOString(),
		}),
	];
	// The second event fails after it applied everything: its transaction
	// rolls back.
	const transaction = prisma.$transaction.bind(prisma) as (
		fn: (tx: unknown) => Promise<unknown>,
		options?: unknown
	) => Promise<unknown>;
	const spy = vi
		.spyOn(prisma, '$transaction')
		.mockImplementationOnce(transaction as never)
		.mockImplementationOnce(((
			fn: (tx: unknown) => Promise<unknown>,
			options?: unknown
		) =>
			transaction(async (tx) => {
				await fn(tx);
				throw new Error('boom');
			}, options)) as never);
	try {
		expect((await post(batch)).statusCode).toBe(500);
	} finally {
		spy.mockRestore();
	}
	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
	expect((await memberRow(orgId, carol)).dormantAt).toBeNull();
	expect(await prisma.wcEvent.count()).toBe(1);

	expect(await deliver(...batch)).toEqual({
		applied: 2,
		ignored: 1,
		rejected: 0,
	});
	expect((await memberRow(orgId, carol)).dormantAt).not.toBeNull();
	expect(
		(await prisma.wcPlan.findUniqueOrThrow({ where: { orgId } }))
			.suspendedAt
	).not.toBeNull();
	for (const e of batch.slice(0, 2)) {
		expect(await auditsOf(e.id)).toEqual(['member.dormant']);
	}
});

/// Phase 2e2: the end of a booking keeps the company readable. Alice (owner)
/// and Bob (admin), both in T1, each with the org key and a wrap of T1's key,
/// and an org vault.
async function bookedCompany() {
	const alice = await person('alice', co('c1', 'owner', [T1]));
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const bob = await person('bob', co('c1', 'admin', [T1]));
	await setMembershipKey(bob, orgId);
	await grantOrgKeys(alice);
	const t1 = await teamOf(T1.id);
	await setTeamKey(alice, orgId, t1);
	const requests = await api('GET', '/api/v1/key-requests', alice);
	for (const req of requests.json<{ id: string }[]>()) {
		const done = await api(
			'POST',
			`/api/v1/key-requests/${req.id}`,
			alice,
			{
				envelope: WRAP,
			}
		);
		expect(done.statusCode).toBe(204);
	}
	const created = await createOrgVault(alice, orgId);
	expect(created.statusCode).toBe(201);
	return {
		alice,
		bob,
		orgId,
		t1,
		vaultId: created.json<{ id: string }>().id,
	};
}

/// What WireCloud sends when a booking ends: a revocation per person, then
/// the suspension; the revocations `offset` ms before it.
function bookingEnd(accounts: string[], offset = 5) {
	const at = Date.now();
	return [
		...accounts.map((account) =>
			event('membership.revoked', {
				company: 'c1',
				account,
				at: new Date(at - offset).toISOString(),
			})
		),
		event('org.suspended', {
			company: 'c1',
			at: new Date(at).toISOString(),
		}),
	];
}

const postItem = (who: Who, vaultId: string) =>
	api('POST', `/api/v1/vaults/${vaultId}/items`, who, {
		id: uuid7(),
		itemKey: SEALED,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: SEALED,
	});
const wakes = (memberId: string) =>
	prisma.auditEvent.findMany({
		where: { action: 'member.wake', targetId: memberId },
	});

test('booking end: revoked then suspended within 60 s keeps members read-only', async () => {
	const { alice, bob, orgId, t1, vaultId } = await bookedCompany();
	const events = bookingEnd(['alice', 'bob']);

	expect(await deliver(...events)).toEqual({
		applied: 3,
		ignored: 0,
		rejected: 0,
	});

	const suspension = events[2];
	for (const [who, revocation] of [
		[alice, events[0]],
		[bob, events[1]],
	] as const) {
		const row = await memberRow(orgId, who);
		expect(row).toMatchObject({
			dormantAt: null,
			revokedAt: null,
			revokedTeams: null,
		});
		expect(await inTeam(t1, who)).toBe(true);
		const [wake] = await wakes(row.id);
		expect(wake.actorUserId).toBeNull();
		expect(wake.data).toEqual({
			source: 'wirecloud',
			eventId: suspension.id,
			revokedBy: revocation.id,
		});

		const sync = await api('GET', '/api/v1/sync', who);
		expect(sync.statusCode).toBe(200);
		type Org = {
			id: string;
			orgKey: { grant: unknown };
			teams: { id: string; key?: { grant: unknown } }[];
			wirecloud?: { suspended: boolean };
		};
		const body = sync.json<{ orgs: Org[]; vaults: { id: string }[] }>();
		const org = body.orgs.find((o) => o.id === orgId);
		expect(org?.wirecloud?.suspended).toBe(true);
		expect(org?.orgKey.grant).not.toBeNull();
		expect(org?.teams.find((t) => t.id === t1)?.key?.grant).toBeTruthy();
		expect(body.vaults.map((v) => v.id)).toContain(vaultId);
		expect(
			(await api('GET', `/api/v1/vaults/${vaultId}/history`, who))
				.statusCode
		).toBe(200);
		const write = await postItem(who, vaultId);
		expect([write.statusCode, write.json().code]).toEqual([409, 'WC-SUS']);
	}
	expect(await prisma.keyRequest.count({ where: { orgId } })).toBe(0);
});

test('a revocation more than 60 s before the suspension stays', async () => {
	const { bob, orgId } = await bookedCompany();

	await deliver(...bookingEnd(['bob'], 60_001));

	const row = await memberRow(orgId, bob);
	expect(row.dormantAt).not.toBeNull();
	expect(row.revokedAt).not.toBeNull();
	expect(await wakes(row.id)).toEqual([]);
});

test('a revocation with a later at than the suspension stays', async () => {
	const { bob, orgId } = await bookedCompany();

	await deliver(...bookingEnd(['bob'], -1));

	const row = await memberRow(orgId, bob);
	expect(row.dormantAt).not.toBeNull();
	expect(await wakes(row.id)).toEqual([]);
});

test('suspension without revocations changes no membership', async () => {
	const { orgId } = await bookedCompany();
	const rows = () =>
		prisma.member.findMany({
			where: { organizationId: orgId },
			orderBy: { id: 'asc' },
		});
	const before = await rows();

	const e = event('org.suspended', { company: 'c1' });
	await deliver(e);

	expect(await rows()).toEqual(before);
	expect(await auditsOf(e.id)).toEqual(['org.suspend']);
});

test('resume after booking end restores writing without new keys', async () => {
	const { bob, orgId, vaultId } = await bookedCompany();
	const bobId = await memberId(orgId, bob);
	const wraps = () =>
		prisma.teamKeyGrant.findMany({
			where: { granteeId: bobId },
			orderBy: { id: 'asc' },
		});
	const before = await wraps();
	await deliver(...bookingEnd(['bob']));

	await deliver(event('org.resumed', { company: 'c1' }));

	// The resumption ended the session: a new sign-in, with the company.
	expect((await postItem(bob, vaultId)).statusCode).toBe(401);
	const again = await person('bob', co('c1', 'admin', [T1]));
	expect((await postItem(again, vaultId)).statusCode).toBe(201);
	expect(await wraps()).toEqual(before);
	expect(await prisma.orgKeyGrant.count({ where: { memberId: bobId } })).toBe(
		1
	);
	expect(await prisma.keyRequest.count({ where: { orgId } })).toBe(0);
});

test('org.resumed ends the sessions of active members', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const carol = await person('carol', co('c2'));
	const orgId = await orgOf('c1');
	const service = await prisma.user.create({
		data: {
			id: randomUUID(),
			name: 'Provisioner',
			email: 'provisioner@example.com',
			serviceOrgId: orgId,
		},
	});
	await prisma.member.create({
		data: {
			id: randomUUID(),
			organizationId: orgId,
			userId: service.id,
			role: 'member',
			createdAt: new Date(),
		},
	});
	const ctx = await auth.$context;
	const { token } = await ctx.internalAdapter.createSession(service.id);
	const bearer = `Bearer ${token}.${await makeSignature(token, ctx.secret)}`;
	const asService = () =>
		call('GET', '/api/v1/sync', { headers: { authorization: bearer } });
	expect((await asService()).statusCode).not.toBe(401);
	await deliver(event('org.suspended', { company: 'c1' }));

	const resumed = event('org.resumed', { company: 'c1' });
	await deliver(resumed);

	expect((await api('GET', '/api/v1/sync', alice)).statusCode).toBe(401);
	expect(await prisma.session.count({ where: { userId: alice.id } })).toBe(0);
	expect((await asService()).statusCode).not.toBe(401);
	expect((await api('GET', '/api/v1/sync', carol)).statusCode).toBe(200);
	const [audit] = await prisma.auditEvent.findMany({
		where: { action: 'org.resume', targetId: orgId },
	});
	expect(audit.data).toEqual({
		source: 'wirecloud',
		eventId: resumed.id,
		sessionsEnded: 1,
	});
});

test('removed while the booking had ended: no access after the resumption', async () => {
	const { bob, orgId, vaultId } = await bookedCompany();
	await deliver(...bookingEnd(['bob']));
	expect((await memberRow(orgId, bob)).dormantAt).toBeNull();

	await deliver(event('org.resumed', { company: 'c1' }));
	expect((await postItem(bob, vaultId)).statusCode).toBe(401);
	// WireCloud no longer lists the company for him.
	const again = await person('bob');

	expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
	const sync = await api('GET', '/api/v1/sync', again);
	expect(sync.statusCode).toBe(200);
	expect(
		sync.json<{ orgs: { id: string }[] }>().orgs.map((o) => o.id)
	).not.toContain(orgId);
	expect((await postItem(again, vaultId)).statusCode).toBe(404);
});

test('duplicate suspended event wakes once', async () => {
	const { alice, bob, orgId } = await bookedCompany();
	const events = bookingEnd(['alice', 'bob']);
	await deliver(...events);

	expect(await deliver(events[2])).toEqual({
		applied: 0,
		ignored: 1,
		rejected: 0,
	});

	for (const who of [alice, bob]) {
		expect(await wakes(await memberId(orgId, who))).toHaveLength(1);
	}
});

test('a membership made dormant by a sign-in contract is never woken by a suspension', async () => {
	const { orgId } = await bookedCompany();
	const bob = await person('bob');
	expect(await memberRow(orgId, bob)).toMatchObject({ revokedAt: null });

	await deliver(event('org.suspended', { company: 'c1' }));

	const row = await memberRow(orgId, bob);
	expect(row.dormantAt).not.toBeNull();
	expect(await wakes(row.id)).toEqual([]);
});

test('snapshot leaves memberships that joined or changed after its at', async () => {
	const alice = await person('alice', co('c1', 'owner'));
	const carol = await person('carol', co('c1'));
	const orgId = await orgOf('c1');
	const at = new Date();
	await new Promise((resolve) => setTimeout(resolve, 5));
	// After the snapshot was taken: bob joins, alice becomes an admin.
	const bob = await person('bob', co('c1'));
	await person('alice', co('c1', 'admin'));

	const e = event('membership.snapshot', {
		at: at.toISOString(),
		memberships: [{ company: 'c1', account: 'alice', role: 'owner' }],
	});
	expect((await deliver(e)).applied).toBe(1);

	expect(await memberRow(orgId, alice)).toMatchObject({
		role: 'admin',
		dormantAt: null,
	});
	expect((await memberRow(orgId, bob)).dormantAt).toBeNull();
	expect((await memberRow(orgId, carol)).dormantAt).not.toBeNull();
});

test('snapshot runs one transaction per organisation and is recorded last', async () => {
	await person('alice', co('c1', 'owner'), co('c2', 'owner'));
	const carol = await person('carol', co('c1'), co('c2'));
	const orgs = [await orgOf('c1'), await orgOf('c2')];
	const e = event('membership.snapshot', {
		memberships: [
			{ company: 'c1', account: 'alice', role: 'owner' },
			{ company: 'c2', account: 'alice', role: 'owner' },
		],
	});
	const carolDormant = async () =>
		Promise.all(
			orgs.map(
				async (orgId) => !!(await memberRow(orgId, carol)).dormantAt
			)
		);
	// The second organisation fails after it applied everything.
	const transaction = prisma.$transaction.bind(prisma) as (
		fn: (tx: unknown) => Promise<unknown>,
		options?: unknown
	) => Promise<unknown>;
	const spy = vi
		.spyOn(prisma, '$transaction')
		.mockImplementationOnce(transaction as never)
		.mockImplementationOnce(((
			fn: (tx: unknown) => Promise<unknown>,
			options?: unknown
		) =>
			transaction(async (tx) => {
				await fn(tx);
				throw new Error('boom');
			}, options)) as never);
	try {
		expect((await post([e])).statusCode).toBe(500);
	} finally {
		spy.mockRestore();
	}
	expect((await carolDormant()).sort()).toEqual([false, true]);
	expect(await prisma.wcEvent.count({ where: { id: e.id } })).toBe(0);

	expect(await deliver(e)).toEqual({ applied: 1, ignored: 0, rejected: 0 });
	expect(await carolDormant()).toEqual([true, true]);
	expect(await deliver(e)).toEqual({ applied: 0, ignored: 1, rejected: 0 });
});

test('snapshot, events and sign-ins at the same time all go through', async () => {
	const alice = await person('alice', co('c1', 'owner'), co('c2', 'owner'));
	const c1 = await orgOf('c1');
	const c2 = await orgOf('c2');
	// c1 has keys (its org lock is a row), c2 none but a members limit (the
	// sign-in counts seats under its plan row).
	await setKeys(alice, c1);
	await person('bob', co('c1'), co('c2'));
	const everyone = (subs: string[]) =>
		subs.flatMap((account) =>
			['c1', 'c2'].map((company) => ({
				company,
				account,
				role: account === 'alice' ? 'owner' : 'member',
			}))
		);
	const subs = ['alice', 'bob'];
	for (let round = 0; round < 4; round++) {
		const sub = `p${round}`;
		const [snapshot, roles] = await Promise.all([
			post([
				event('membership.snapshot', {
					memberships: everyone([...subs, sub]),
					companies: [
						{
							company: 'c2',
							plan: { key: 'p', limits: { members: 50 } },
						},
					],
				}),
			]),
			post([
				event('membership.role_changed', {
					company: 'c1',
					account: 'bob',
					role: round % 2 ? 'member' : 'admin',
				}),
				event('team.member_added', {
					company: 'c2',
					account: 'bob',
					team: `t${round}`,
					team_name: `T${round}`,
				}),
			]),
			person(sub, co('c1'), co('c2')),
		]);
		expect(snapshot.statusCode).toBe(200);
		expect(roles.statusCode).toBe(200);
		subs.push(sub);
	}
	for (const sub of subs) {
		const who = await userOf(sub);
		for (const orgId of [c1, c2]) {
			expect((await memberRow(orgId, who)).dormantAt).toBeNull();
		}
	}
});

const DAY = 86_400_000;
/// Moves the org's suspension `ms` into the past; its time.
async function suspendedAgo(orgId: string, ms: number) {
	const suspendedAt = new Date(Date.now() - ms);
	await prisma.wcPlan.update({ where: { orgId }, data: { suspendedAt } });
	return suspendedAt;
}
const expiries = (orgId: string) =>
	prisma.auditEvent.findMany({
		where: {
			orgId,
			action: 'member.dormant',
			data: { path: '$.reason', equals: 'read-only-expired' },
		},
	});

test('read-only ends after exactly 30 days, not after 29 days 23 hours', async () => {
	const { alice, bob, orgId, t1 } = await bookedCompany();
	await deliver(...bookingEnd(['alice', 'bob']));
	const { suspendedAt } = await prisma.wcPlan.findUniqueOrThrow({
		where: { orgId },
	});
	const until = suspendedAt!.getTime() + 30 * DAY;
	const sync = await api('GET', '/api/v1/sync', alice);
	expect(
		sync.json<{ orgs: { id: string; readOnlyUntil?: string }[] }>().orgs
	).toContainEqual(
		expect.objectContaining({
			id: orgId,
			readOnlyUntil: new Date(until).toISOString(),
		})
	);

	expect(await expireReadOnly(new Date(until - 3_600_000))).toBe(0);
	expect((await memberRow(orgId, alice)).dormantAt).toBeNull();

	// Both were woken by the booking end; that does not keep them.
	expect(await expireReadOnly(new Date(until))).toBe(2);
	for (const who of [alice, bob]) {
		expect(await memberRow(orgId, who)).toMatchObject({
			revokedAt: null,
			revokedTeams: null,
		});
		expect((await memberRow(orgId, who)).dormantAt).not.toBeNull();
		expect(await inTeam(t1, who)).toBe(false);
	}
	const audits = await expiries(orgId);
	expect(audits).toHaveLength(2);
	for (const audit of audits) {
		expect(audit.actorUserId).toBeNull();
		expect(audit.data).toEqual({
			source: 'wirecloud',
			reason: 'read-only-expired',
		});
	}
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);

	// A second run changes nothing and writes no audit.
	expect(await expireReadOnly(new Date(until + DAY))).toBe(0);
	expect(await expiries(orgId)).toHaveLength(2);
});

test('the check after a snapshot, too, ends the read-only time after 30 days and not an hour before', async () => {
	const { alice, orgId } = await bookedCompany();
	await deliver(...bookingEnd(['alice', 'bob']));
	await suspendedAgo(orgId, 30 * DAY - 3_600_000);
	// An organisation past its 30 days whose id sorts after every other:
	// the check goes in id order (`expireReadOnly`), so once its member is
	// dormant, it has passed the others.
	const witness = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
	await prisma.organization.create({
		data: {
			id: witness,
			name: 'Witness',
			slug: 'witness',
			createdAt: new Date(),
		},
	});
	await prisma.member.create({
		data: {
			id: randomUUID(),
			organizationId: witness,
			userId: alice.id,
			role: 'member',
			createdAt: new Date(),
		},
	});
	await prisma.wcPlan.create({
		data: { orgId: witness, suspendedAt: new Date(Date.now() - 31 * DAY) },
	});
	const dormant = (org: string) =>
		vi.waitFor(
			async () =>
				expect((await memberRow(org, alice)).dormantAt).not.toBeNull(),
			{ timeout: 10_000 }
		);

	await deliver(event('membership.snapshot', { memberships: [] }));
	await dormant(witness);
	expect((await memberRow(orgId, alice)).dormantAt).toBeNull();

	await suspendedAgo(orgId, 30 * DAY);
	await deliver(event('membership.snapshot', { memberships: [] }));
	await dormant(orgId);
});

test('a member the end of the read-only time made dormant is not woken by a later booking end', async () => {
	const { alice, bob, orgId } = await bookedCompany();
	await deliver(...bookingEnd(['alice', 'bob']));
	await suspendedAgo(orgId, 31 * DAY);
	expect(await expireReadOnly()).toBe(2);
	await deliver(event('org.resumed', { company: 'c1' }));

	await deliver(...bookingEnd(['alice', 'bob']));

	for (const who of [alice, bob]) {
		const row = await memberRow(orgId, who);
		expect(row.dormantAt).not.toBeNull();
		// Only the wake of the first booking end.
		expect(await wakes(row.id)).toHaveLength(1);
	}
});

test('a suspension lifted before the 30 days makes nobody dormant', async () => {
	const { alice, orgId } = await bookedCompany();
	await deliver(...bookingEnd(['alice', 'bob']));
	await suspendedAgo(orgId, 29 * DAY);
	await deliver(event('org.resumed', { company: 'c1' }));

	expect(await expireReadOnly(new Date(Date.now() + 365 * DAY))).toBe(0);
	expect((await memberRow(orgId, alice)).dormantAt).toBeNull();
});

test('an expired org the check has not reached answers WC-END and is left out of the sync', async () => {
	const { alice, orgId, vaultId } = await bookedCompany();
	await deliver(...bookingEnd(['alice', 'bob']));
	await suspendedAgo(orgId, 30 * DAY);

	const members = await api('GET', `/api/v1/orgs/${orgId}/members`, alice);
	expect([members.statusCode, members.json().code]).toEqual([403, 'WC-END']);
	const sync = await api('GET', '/api/v1/sync', alice);
	const body = sync.json<{
		orgs: { id: string }[];
		vaults: { id: string }[];
	}>();
	expect(body.orgs.map((o) => o.id)).not.toContain(orgId);
	expect(body.vaults.map((v) => v.id)).not.toContain(vaultId);
	// The read-only sign-in no longer counts it.
	const refused = await signInThrough(fake, {
		sub: 'alice',
		email: 'alice@example.com',
		name: 'alice',
		wc: { ver: 1, error: 'no_grant' },
	});
	expect(refused.location).toContain('wc_error=no_grant');
});

test('after the read-only time a new booking and a sign-in bring the access back', async () => {
	const { alice, bob, orgId, t1, vaultId } = await bookedCompany();
	// Bob was removed before the booking end; he stays out.
	await deliver(
		event('membership.revoked', {
			company: 'c1',
			account: 'bob',
			at: new Date(Date.now() - 120_000).toISOString(),
		})
	);
	await deliver(...bookingEnd(['alice']));
	await suspendedAgo(orgId, 31 * DAY);
	expect(await expireReadOnly()).toBe(1);
	expect((await memberRow(orgId, alice)).dormantAt).not.toBeNull();

	const resumed = event('org.resumed', { company: 'c1' });
	await deliver(resumed);

	// The expiry made her dormant: she signs in fresh. Bob was not.
	expect((await api('GET', '/api/v1/sync', alice)).statusCode).toBe(401);
	expect((await api('GET', '/api/v1/sync', bob)).statusCode).toBe(200);
	const [audit] = await prisma.auditEvent.findMany({
		where: { action: 'org.resume', targetId: orgId },
	});
	expect(audit.data).toMatchObject({ sessionsEnded: 1 });
	// A token issued after she went dormant (seconds).
	await new Promise((resolve) => setTimeout(resolve, 1_100));
	const again = await person('alice', co('c1', 'owner', [T1]));
	expect(await memberRow(orgId, again)).toMatchObject({
		dormantAt: null,
		revokedAt: null,
	});
	expect(await inTeam(t1, again)).toBe(true);
	const sync = await api('GET', '/api/v1/sync', again);
	const org = sync
		.json<{
			orgs: {
				id: string;
				readOnlyUntil?: string;
				wirecloud?: { suspended: boolean };
			}[];
		}>()
		.orgs.find((o) => o.id === orgId);
	expect(org?.wirecloud?.suspended).toBe(false);
	expect(org?.readOnlyUntil).toBeUndefined();
	expect((await postItem(again, vaultId)).statusCode).toBe(201);
});

test('a revoked member that WireCloud then suspended or whose company it deleted is never woken', async () => {
	for (const type of ['account.suspended', 'org.deleted']) {
		await resetDatabase();
		await prisma.externalRef.deleteMany();
		const { bob, orgId } = await bookedCompany();
		const [revoked, suspended] = bookingEnd(['bob']);
		await deliver(revoked);
		await deliver(
			event(
				type,
				type === 'org.deleted' ? { company: 'c1' } : { account: 'bob' }
			)
		);
		expect(await memberRow(orgId, bob)).toMatchObject({
			revokedAt: null,
			revokedTeams: null,
		});

		await deliver({ ...suspended, sequence: ++sequence });

		expect((await memberRow(orgId, bob)).dormantAt).not.toBeNull();
		expect(await wakes(await memberId(orgId, bob))).toEqual([]);
	}
});

test('waking brings back only the teams it left that are still there, and audits only member.wake', async () => {
	const { alice, bob, t1 } = await bookedCompany();
	const T2 = { id: 'team-2', name: 'Dev' };
	const T3 = { id: 'team-3', name: 'QA' };
	for (const team of [T2, T3]) {
		await deliver(
			event('team.member_added', {
				company: 'c1',
				account: 'alice',
				team: team.id,
				team_name: team.name,
			})
		);
	}
	const [t2, t3] = [await teamOf(T2.id), await teamOf(T3.id)];
	const [revokeAlice, revokeBob, suspension] = bookingEnd(['alice', 'bob']);
	await deliver(revokeAlice, revokeBob);
	await deliver(event('team.deleted', { company: 'c1', team: T3.id }));
	await deliver({ ...suspension, sequence: ++sequence });

	expect(await inTeam(t1, alice)).toBe(true);
	expect(await inTeam(t2, alice)).toBe(true);
	expect(await inTeam(t3, alice)).toBe(false);
	expect(await inTeam(t1, bob)).toBe(true);
	expect(await inTeam(t2, bob)).toBe(false);
	expect(await auditsOf(suspension.id)).toEqual([
		'member.wake',
		'member.wake',
		'org.suspend',
	]);
});

test('a revocation exactly 60 s before the suspension is woken', async () => {
	const { bob, orgId } = await bookedCompany();

	await deliver(...bookingEnd(['bob'], 60_000));

	expect((await memberRow(orgId, bob)).dormantAt).toBeNull();
});

test('a booking end whose transaction failed wakes once when delivered again', async () => {
	const { alice, bob, orgId } = await bookedCompany();
	const [revokeAlice, revokeBob, suspension] = bookingEnd(['alice', 'bob']);
	await deliver(revokeAlice, revokeBob);
	const transaction = prisma.$transaction.bind(prisma) as (
		fn: (tx: unknown) => Promise<unknown>,
		options?: unknown
	) => Promise<unknown>;
	const spy = vi.spyOn(prisma, '$transaction').mockImplementationOnce(((
		fn: (tx: unknown) => Promise<unknown>,
		options?: unknown
	) =>
		transaction(async (tx) => {
			await fn(tx);
			throw new Error('boom');
		}, options)) as never);
	try {
		expect((await post([suspension])).statusCode).toBe(500);
	} finally {
		spy.mockRestore();
	}
	expect((await memberRow(orgId, alice)).dormantAt).not.toBeNull();

	expect(await deliver(suspension)).toEqual({
		applied: 1,
		ignored: 0,
		rejected: 0,
	});
	for (const who of [alice, bob]) {
		expect((await memberRow(orgId, who)).dormantAt).toBeNull();
		expect(await wakes(await memberId(orgId, who))).toHaveLength(1);
	}
});

test('an expired org the check has not reached lists and fulfils no key requests and approves no recovery', async () => {
	const { alice, bob, orgId } = await bookedCompany();
	// Carol joins T1 with a membership key: a team_key request waits.
	const carol = await person('carol', co('c1', 'member', [T1]));
	await setMembershipKey(carol, orgId);
	await deliver(event('org.suspended', { company: 'c1' }));
	// Bob could recover his account through the org, and asked to.
	const orgKey = await prisma.orgKey.update({
		where: { orgId },
		data: { recoveryEnabled: true },
	});
	const bobId = await memberId(orgId, bob);
	const bobKey = await prisma.membershipKey.update({
		where: { memberId: bobId },
		data: { recoveryWrap: WRAP, recoveryOrgKeyId: orgKey.keyId },
	});
	const recovery = await prisma.recoveryRequest.create({
		data: {
			orgId,
			memberId: bobId,
			userKeyId: 1,
			membershipKeyId: bobKey.keyId,
			recoveryOrgKeyId: orgKey.keyId,
		},
	});
	const requests = async () =>
		(await api('GET', '/api/v1/key-requests', alice))
			.json<{ id: string; orgId: string }[]>()
			.filter((r) => r.orgId === orgId);
	const recoveryOrgs = async () =>
		(await api('GET', '/api/v1/keys/me/recovery-orgs', bob))
			.json<{ orgId: string }[]>()
			.map((o) => o.orgId);
	const [open] = await requests();
	expect(open).toBeDefined();
	expect(await recoveryOrgs()).toContain(orgId);

	await suspendedAgo(orgId, 30 * DAY);

	expect(await requests()).toEqual([]);
	expect(await recoveryOrgs()).not.toContain(orgId);
	const fulfil = await api('POST', `/api/v1/key-requests/${open.id}`, alice, {
		envelope: WRAP,
	});
	expect([fulfil.statusCode, fulfil.json().code]).toEqual([403, 'WC-END']);
	const approved = await api(
		'POST',
		`/api/v1/recovery-requests/${recovery.id}/approve`,
		alice,
		{ privateWrap: WRAP }
	);
	expect([approved.statusCode, approved.json().code]).toEqual([
		403,
		'WC-END',
	]);
});

test('a failing read-only check does not fail the snapshot; the next run catches up', async () => {
	const { orgId } = await bookedCompany();
	await deliver(event('org.suspended', { company: 'c1' }));
	await suspendedAgo(orgId, 30 * DAY);
	const spy = vi
		.spyOn(prisma.wcPlan, 'findMany')
		.mockRejectedValueOnce(new Error('boom'));
	const e = event('membership.snapshot', { memberships: [] });
	try {
		expect(await deliver(e)).toEqual({
			applied: 1,
			ignored: 0,
			rejected: 0,
		});
		expect(spy).toHaveBeenCalled();
	} finally {
		spy.mockRestore();
	}
	expect(await prisma.wcEvent.count({ where: { id: e.id } })).toBe(1);
	expect(await expiries(orgId)).toHaveLength(0);

	expect(await expireReadOnly()).toBe(2);
});
