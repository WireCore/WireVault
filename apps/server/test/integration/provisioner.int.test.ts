import { beforeEach, expect, test, vi } from 'vitest';

// With SMTP, so that mails go out (sendMail is mocked).
vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import { call } from '../helpers/app';
import { proofUser } from '../helpers/proof';
import {
	SEALED,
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
	uuid7,
} from '../helpers/org';

/// Provisioner service accounts (phase 2c2, tasks 1 and 2): creation by a
/// manager, the one-time setup token, status, the role lock, removal and the
/// bearer session confined to a fixed set of routes.

let owner: Who;
let orgId: string;

beforeEach(async () => {
	await resetDatabase();
	owner = await account('owner');
	orgId = await createOrg(owner);
});

let address = 0;
// The setup route allows 5 calls per minute and address.
const setup = (payload: unknown) =>
	call('POST', '/api/v1/service/setup', {
		remoteAddress: `10.77.${Math.floor(address / 250)}.${(address++ % 250) + 1}`,
		payload,
	});

async function createProvisioner(by: Who = owner) {
	const response = await api('POST', `/api/v1/orgs/${orgId}/provisioner`, by);
	expect(response.statusCode).toBe(201);
	return response.json<{ memberId: string; setupToken: string }>();
}

async function setUpProvisioner(publicKey = pub(5)) {
	const created = await createProvisioner();
	const response = await setup({ token: created.setupToken, publicKey });
	expect(response.statusCode).toBe(201);
	return {
		...created,
		...response.json<{
			userId: string;
			orgId: string;
			memberId: string;
			apiToken: string;
		}>(),
	};
}

const status = (who: Who = owner) =>
	api('GET', `/api/v1/orgs/${orgId}/provisioner`, who);

type Opened = {
	sessionToken: string;
	userId: string;
	orgId: string;
	memberId: string;
	keyId: number;
};

// The session route allows 10 calls per minute and address.
const openSession = (token: string) =>
	call('POST', '/api/v1/service/session', {
		remoteAddress: `10.79.${Math.floor(address / 250)}.${(address++ % 250) + 1}`,
		payload: { token },
	});

/// A request with the service session in the `Authorization` header.
const asService = (
	sessionToken: string,
	method: 'GET' | 'PUT' | 'POST',
	url: string,
	payload?: unknown
) =>
	call(method, url, {
		payload,
		headers: { authorization: `Bearer ${sessionToken}` },
	});

/// A set-up provisioner (key pair of the test) with a session that passed
/// the possession proof.
async function signedInProvisioner() {
	const keys = proofUser();
	const provisioner = await setUpProvisioner(
		keys.userPublic.toString('base64')
	);
	const opened = await openSession(provisioner.apiToken);
	expect(opened.statusCode).toBe(201);
	const { sessionToken } = opened.json<Opened>();
	const challenge = await asService(
		sessionToken,
		'POST',
		'/api/v1/keys/me/proof/challenge'
	);
	expect(challenge.statusCode).toBe(201);
	const { id, serverPublicKey, nonce } = challenge.json<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>();
	const proof = await asService(
		sessionToken,
		'POST',
		'/api/v1/keys/me/proof',
		{
			id,
			tag: keys.userTag(serverPublicKey, nonce),
		}
	);
	expect(proof.statusCode).toBe(204);
	return { ...provisioner, sessionToken, keys };
}

test('manager creates a provisioner once', async () => {
	const created = await createProvisioner();
	expect(created.setupToken).toMatch(/^wvsetup_[A-Za-z0-9_-]{43}$/);

	const member = await prisma.member.findUniqueOrThrow({
		where: { id: created.memberId },
		include: { user: { include: { accounts: true } } },
	});
	expect(member.organizationId).toBe(orgId);
	expect(member.role).toBe('member');
	expect(member.user.serviceOrgId).toBe(orgId);
	expect(member.user.serviceKind).toBe('provisioner');
	expect(member.user.name).toBe('Provisioner');
	expect(member.user.email).toBe(
		`provisioner-${member.userId}@service.invalid`
	);
	expect(member.user.emailVerified).toBe(true);
	expect(member.user.accounts).toEqual([]);
	// Only the hash is stored.
	const token = await prisma.serviceToken.findFirstOrThrow({
		where: { userId: member.userId },
	});
	expect(token.kind).toBe('setup');
	expect(Buffer.from(token.tokenHash)).toEqual(
		createHash('sha256').update(created.setupToken).digest()
	);
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'provisioner.create',
				actorUserId: owner.id,
			},
		})
	).toBe(1);
	// Joined like any member.
	expect(
		await prisma.auditEvent.count({
			where: { orgId, action: 'member.join', targetId: member.id },
		})
	).toBe(1);

	const again = await api('POST', `/api/v1/orgs/${orgId}/provisioner`, owner);
	expect(again.statusCode).toBe(409);
	expect(again.json<{ code: string }>().code).toBe('PV-EX');

	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	const refused = await api('POST', `/api/v1/orgs/${orgId}/provisioner`, bob);
	expect(refused.statusCode).toBe(403);
	expect(refused.json<{ code: string }>().code).toBe('A-NATR');
});

test('setup consumes the token once', async () => {
	const created = await createProvisioner();
	const publicKey = pub(5);
	const done = await setup({ token: created.setupToken, publicKey });
	expect(done.statusCode).toBe(201);
	const body = done.json<{
		userId: string;
		orgId: string;
		memberId: string;
		apiToken: string;
	}>();
	expect(body.orgId).toBe(orgId);
	expect(body.memberId).toBe(created.memberId);
	expect(body.apiToken).toMatch(/^wvapi_[A-Za-z0-9_-]{43}$/);
	const keys = await prisma.userKeys.findUniqueOrThrow({
		where: { userId: body.userId },
	});
	expect(keys.keyId).toBe(1);
	expect(Buffer.from(keys.publicKey).toString('base64')).toBe(publicKey);
	expect(
		await prisma.userKeyWrap.count({ where: { userId: body.userId } })
	).toBe(0);
	const tokens = await prisma.serviceToken.findMany({
		where: { userId: body.userId },
	});
	expect(tokens.map((t) => [t.kind, t.expiresAt])).toEqual([['api', null]]);
	expect(Buffer.from(tokens[0].tokenHash)).toEqual(
		createHash('sha256').update(body.apiToken).digest()
	);
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'provisioner.setup',
				actorUserId: body.userId,
			},
		})
	).toBe(1);

	const again = await setup({ token: created.setupToken, publicKey });
	expect(again.statusCode).toBe(401);
	expect(again.json<{ code: string }>().code).toBe('PV-TOK');

	const unknown = await setup({ token: 'wvsetup_nope', publicKey });
	expect(unknown.statusCode).toBe(401);
	expect(unknown.json<{ code: string }>().code).toBe('PV-TOK');

	// A fresh token, two setups at once: exactly one wins.
	await prisma.user.deleteMany({ where: { serviceOrgId: orgId } });
	const fresh = await createProvisioner();
	const both = await Promise.all([
		setup({ token: fresh.setupToken, publicKey: pub(6) }),
		setup({ token: fresh.setupToken, publicKey: pub(7) }),
	]);
	expect(both.map((r) => r.statusCode).sort()).toEqual([201, 401]);
	expect(
		await prisma.userKeys.count({
			where: { user: { serviceOrgId: orgId } },
		})
	).toBe(1);
});

test('expired setup token is refused, and the status says it expired', async () => {
	const created = await createProvisioner();
	await prisma.serviceToken.updateMany({
		where: { kind: 'setup' },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	expect((await status()).json()).toMatchObject({
		setUp: false,
		setupExpired: true,
	});
	const response = await setup({
		token: created.setupToken,
		publicKey: pub(5),
	});
	expect(response.statusCode).toBe(401);
	expect(response.json<{ code: string }>().code).toBe('PV-TOK');
	expect(
		await prisma.userKeys.count({
			where: { user: { serviceOrgId: orgId } },
		})
	).toBe(0);
});

test('status reports setup and membership key', async () => {
	const missing = await status();
	expect(missing.statusCode).toBe(404);
	expect(missing.json<{ code: string }>().code).toBe('PV-NF');

	const created = await createProvisioner();
	const before = await status();
	expect(before.statusCode).toBe(200);
	expect(before.json()).toEqual({
		memberId: created.memberId,
		setUp: false,
		setupExpired: false,
		membershipPublicKey: null,
		lastSeenAt: null,
	});

	const done = await setup({ token: created.setupToken, publicKey: pub(5) });
	expect(done.statusCode).toBe(201);
	const { userId } = done.json<{ userId: string }>();
	await prisma.membershipKey.create({
		data: {
			memberId: created.memberId,
			orgId,
			userId,
			keyId: 1,
			publicKey: Buffer.alloc(32, 8),
			privateWrap: WRAP,
		},
	});
	const seen = new Date('2026-12-10T12:00:00.000Z');
	await prisma.session.create({
		data: {
			id: uuid7(),
			token: uuid7(),
			userId,
			expiresAt: new Date(Date.now() + 60_000),
			updatedAt: seen,
		},
	});
	const after = await status();
	expect(after.json()).toEqual({
		memberId: created.memberId,
		setUp: true,
		setupExpired: false,
		membershipPublicKey: pub(8),
		lastSeenAt: seen.toISOString(),
	});

	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	const refused = await status(bob);
	expect(refused.statusCode).toBe(403);
	expect(refused.json<{ code: string }>().code).toBe('A-NATR');
});

test('provisioner role cannot change', async () => {
	const created = await createProvisioner();
	const response = await auth('organization/update-member-role', owner, {
		memberId: created.memberId,
		role: 'admin',
		organizationId: orgId,
	});
	expect(response.statusCode).toBe(409);
	expect(response.json<{ code: string }>().code).toBe('PV-ROLE');
	expect(
		(
			await prisma.member.findUniqueOrThrow({
				where: { id: created.memberId },
			})
		).role
	).toBe('member');
});

test('removing the provisioner deletes the service account', async () => {
	await setKeys(owner, orgId);
	const provisioner = await setUpProvisioner();
	const ownerMember = await memberId(orgId, owner);
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{
					granteeType: 'member',
					granteeId: ownerMember,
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
	expect(team.statusCode).toBe(201);
	const teamId = team.json<{ id: string }>().id;
	// The provisioner in the team, holding its key.
	await prisma.teamMember.create({
		data: { id: uuid7(), teamId, userId: provisioner.userId },
	});
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: provisioner.memberId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	await prisma.session.create({
		data: {
			id: uuid7(),
			token: uuid7(),
			userId: provisioner.userId,
			expiresAt: new Date(Date.now() + 60_000),
		},
	});

	const removed = await removeMember(owner, orgId, provisioner.memberId);
	expect(removed.statusCode).toBe(200);
	expect(
		await prisma.user.findUnique({ where: { id: provisioner.userId } })
	).toBeNull();
	expect(
		await prisma.serviceToken.count({
			where: { userId: provisioner.userId },
		})
	).toBe(0);
	expect(
		await prisma.session.count({ where: { userId: provisioner.userId } })
	).toBe(0);
	expect(
		(await prisma.teamKey.findUniqueOrThrow({ where: { teamId } })).stale
	).toBe(true);
	expect((await status()).statusCode).toBe(404);
});

test('deleting the org deletes its provisioner', async () => {
	const provisioner = await setUpProvisioner();
	const deleted = await auth('organization/delete', owner, {
		organizationId: orgId,
	});
	expect(deleted.statusCode).toBe(200);
	expect(
		await prisma.user.findUnique({ where: { id: provisioner.userId } })
	).toBeNull();
	expect(await prisma.serviceToken.count()).toBe(0);
});

test('service accounts are not listed for the instance admin and get no mail', async () => {
	const provisioner = await setUpProvisioner();
	const users = await api('GET', '/api/v1/admin/users', owner);
	expect(users.statusCode).toBe(200);
	expect(users.json<{ id: string }[]>().map((u) => u.id)).toEqual([owner.id]);
	expect(
		(
			await api(
				'POST',
				`/api/v1/admin/users/${provisioner.userId}/password-reset`,
				owner
			)
		).statusCode
	).toBe(404);

	const { email } = await prisma.user.findUniqueOrThrow({
		where: { id: provisioner.userId },
	});
	vi.mocked(sendMail).mockClear();
	for (const to of [email, 'owner@example.com']) {
		const response = await call(
			'POST',
			'/api/auth/request-password-reset',
			{
				remoteAddress: `10.78.0.${address++ % 250}`,
				payload: { email: to, redirectTo: '/reset-password' },
			}
		);
		expect(response.statusCode).toBe(200);
	}
	// Only the normal account got one.
	expect(vi.mocked(sendMail).mock.calls.map(([to]) => to)).toEqual([
		'owner@example.com',
	]);
});

test('member list flags the provisioner', async () => {
	const provisioner = await createProvisioner();
	const response = await api('GET', `/api/v1/orgs/${orgId}/members`, owner);
	expect(response.statusCode).toBe(200);
	const members = response.json<{ memberId: string; service: boolean }[]>();
	expect(members).toHaveLength(2);
	for (const m of members) {
		expect(m.service).toBe(m.memberId === provisioner.memberId);
	}
});

const allMembers = async (org: string) => {
	const team = await prisma.team.findFirstOrThrow({
		where: { organizationId: org, kind: 'all' },
		include: { members: { select: { userId: true } } },
	});
	return { id: team.id, users: team.members.map((m) => m.userId) };
};

test('provisioner setup does not join all-members', async () => {
	// Created before the all-members team exists: the team is made without it.
	await createProvisioner();
	await setKeys(owner, orgId);
	expect((await allMembers(orgId)).users).toEqual([owner.id]);

	// Created after: joined like any member, but not into the team.
	const other = await createOrg(owner);
	await setKeys(owner, other);
	const created = await api(
		'POST',
		`/api/v1/orgs/${other}/provisioner`,
		owner
	);
	expect(created.statusCode).toBe(201);
	const { memberId: later } = created.json<{ memberId: string }>();
	expect((await allMembers(other)).users).toEqual([owner.id]);
	expect(
		await prisma.auditEvent.count({
			where: { orgId: other, action: 'member.join', targetId: later },
		})
	).toBe(1);
});

test('adding the provisioner to all-members is refused', async () => {
	await setKeys(owner, orgId);
	const provisioner = await createProvisioner();
	const all = await allMembers(orgId);
	const ours = await api('POST', `/api/v1/teams/${all.id}/members`, owner, {
		memberId: provisioner.memberId,
	});
	expect([ours.statusCode, ours.json<{ code: string }>().code]).toEqual([
		409,
		'T-ALL',
	]);
	const user = await prisma.member.findUniqueOrThrow({
		where: { id: provisioner.memberId },
	});
	const plugin = await auth('organization/add-team-member', owner, {
		teamId: all.id,
		userId: user.userId,
	});
	expect([plugin.statusCode, plugin.json<{ code: string }>().code]).toEqual([
		403,
		'A-OFF',
	]);
	expect((await allMembers(orgId)).users).toEqual([owner.id]);
});

test('an orphaned service user does not block the org', async () => {
	// Left behind by a create that died between the user and the member row.
	const orphan = await prisma.user.create({
		data: {
			id: randomUUID(),
			name: 'Provisioner',
			email: 'provisioner-orphan@service.invalid',
			emailVerified: true,
			serviceOrgId: orgId,
			serviceKind: 'provisioner',
		},
	});
	const created = await createProvisioner();
	expect(
		await prisma.user.findUnique({ where: { id: orphan.id } })
	).toBeNull();
	expect((await status()).json<{ memberId: string }>().memberId).toBe(
		created.memberId
	);
});

/// The backfill of the migration that brought `serviceKind` (phase 5): its
/// UPDATE statements, run on a row in the state from before it.
async function backfillServiceKinds() {
	const dir = new URL('../../prisma/migrations/', import.meta.url);
	const name = readdirSync(dir).find((d) => d.endsWith('_service_kinds'));
	const sql = readFileSync(new URL(`${name}/migration.sql`, dir), 'utf8');
	const updates = sql.match(/^UPDATE [^;]+;/gm) ?? [];
	expect(updates).not.toEqual([]);
	for (const update of updates) await prisma.$executeRawUnsafe(update);
}

test('a provisioner from before service kinds stays the provisioner', async () => {
	const created = await createProvisioner();
	const { userId } = await prisma.member.findUniqueOrThrow({
		where: { id: created.memberId },
	});
	await prisma.$executeRaw`UPDATE User SET serviceKind = NULL WHERE id = ${userId}`;
	await backfillServiceKinds();

	const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
	expect([user.serviceKind, user.serviceOrgId]).toEqual([
		'provisioner',
		orgId,
	]);
	expect(
		await prisma.user.count({ where: { serviceKind: { not: null } } })
	).toBe(1);
	expect((await status()).json<{ memberId: string }>().memberId).toBe(
		created.memberId
	);
	const second = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		owner
	);
	expect([second.statusCode, second.json().code]).toEqual([409, 'PV-EX']);
});

test('automation accounts of the org neither block nor count as the provisioner', async () => {
	// `serviceOrgId` is not unique any more: automation accounts share it.
	const automation = [];
	for (let i = 0; i < 2; i++) {
		automation.push(
			await prisma.user.create({
				data: {
					id: randomUUID(),
					name: `Automation ${i}`,
					email: `automation-${i}@service.invalid`,
					emailVerified: true,
					serviceOrgId: orgId,
					serviceKind: 'automation',
				},
			})
		);
	}
	const notFound = await status();
	expect([notFound.statusCode, notFound.json().code]).toEqual([404, 'PV-NF']);

	const created = await createProvisioner();
	expect((await status()).json<{ memberId: string }>().memberId).toBe(
		created.memberId
	);
	// Without member rows, yet not taken for orphaned provisioners.
	expect(
		await prisma.user.count({
			where: { id: { in: automation.map((u) => u.id) } },
		})
	).toBe(2);
	const second = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		owner
	);
	expect([second.statusCode, second.json().code]).toEqual([409, 'PV-EX']);
});

test('two managers creating at once make one provisioner', async () => {
	// Two callers, so that only the org row lock orders the creates (each
	// caller's own key lock would order the calls of one caller).
	const admin = await account('admin');
	await join(owner, orgId, admin, 'admin');
	const results = await Promise.all([
		api('POST', `/api/v1/orgs/${orgId}/provisioner`, owner),
		api('POST', `/api/v1/orgs/${orgId}/provisioner`, admin),
	]);
	expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
	expect(
		await prisma.user.count({
			where: { serviceOrgId: orgId, serviceKind: 'provisioner' },
		})
	).toBe(1);
});

test('a create that loses to a parallel one gets 409 PV-EX, not 400 or 500', async () => {
	const { auth: betterAuth } = await import('../../src/lib/auth');
	const addMember = betterAuth.api.addMember;
	let winner: Awaited<ReturnType<typeof api>> | undefined;
	// The second create runs while the first has its service user but no
	// member row yet: it takes that user for an orphan and deletes it.
	const spy = vi
		.spyOn(betterAuth.api, 'addMember')
		.mockImplementationOnce(async (input) => {
			winner = await api(
				'POST',
				`/api/v1/orgs/${orgId}/provisioner`,
				owner
			);
			return addMember(input);
		});
	const loser = await api('POST', `/api/v1/orgs/${orgId}/provisioner`, owner);
	spy.mockRestore();

	expect(winner?.statusCode).toBe(201);
	expect([loser.statusCode, loser.json().code]).toEqual([409, 'PV-EX']);
	expect(await prisma.user.count({ where: { serviceOrgId: orgId } })).toBe(1);
	expect((await status()).json<{ memberId: string }>().memberId).toBe(
		winner!.json<{ memberId: string }>().memberId
	);
});

test('api token yields a bearer session', async () => {
	await setKeys(owner, orgId);
	const keys = proofUser();
	const provisioner = await setUpProvisioner(
		keys.userPublic.toString('base64')
	);
	const opened = await openSession(provisioner.apiToken);
	expect(opened.statusCode).toBe(201);
	const body = opened.json<Opened>();
	expect(body).toEqual({
		sessionToken: expect.any(String),
		userId: provisioner.userId,
		orgId,
		memberId: provisioner.memberId,
		keyId: 1,
	});

	const me = await asService(body.sessionToken, 'GET', '/api/v1/keys/me');
	expect(me.statusCode).toBe(200);
	expect(me.json<{ keyId: number; publicKey: string }>()).toMatchObject({
		keyId: 1,
		publicKey: keys.userPublic.toString('base64'),
	});

	const challenge = await asService(
		body.sessionToken,
		'POST',
		'/api/v1/keys/me/proof/challenge'
	);
	expect(challenge.statusCode).toBe(201);
	const { id, serverPublicKey, nonce } = challenge.json<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>();
	const proof = await asService(
		body.sessionToken,
		'POST',
		'/api/v1/keys/me/proof',
		{ id, tag: keys.userTag(serverPublicKey, nonce) }
	);
	expect(proof.statusCode).toBe(204);

	const membership = await asService(
		body.sessionToken,
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key`,
		{ keyId: 1, publicKey: pub(2), privateWrap: WRAP }
	);
	expect(membership.statusCode).toBe(201);
});

test('service session is confined to the allowlist', async () => {
	const { sessionToken, memberId: provisionerId } =
		await signedInProvisioner();
	const refused = async (response: {
		statusCode: number;
		json: <T>() => T;
	}) => {
		expect(response.statusCode).toBe(403);
		expect(response.json<{ code: string }>().code).toBe('PV-SVC');
	};
	// There is no GET /api/v1/vaults: a read and a write outside the list.
	await refused(
		await asService(sessionToken, 'GET', `/api/v1/orgs/${orgId}/members`)
	);
	await refused(
		await asService(sessionToken, 'POST', '/api/v1/vaults', {
			id: uuid7(),
			name: SEALED,
			keyVersion: 1,
			grant: { envelope: WRAP },
		})
	);
	await refused(
		await asService(
			sessionToken,
			'POST',
			`/api/v1/orgs/${orgId}/provisioner`
		)
	);
	await refused(
		await asService(sessionToken, 'POST', '/api/auth/organization/leave', {
			organizationId: orgId,
		})
	);
	// Before the role lock (PV-ROLE): nothing of the plugin runs.
	await refused(
		await asService(
			sessionToken,
			'POST',
			'/api/auth/organization/update-member-role',
			{ memberId: provisionerId, role: 'admin', organizationId: orgId }
		)
	);
	// The same session as a cookie.
	const name = /([^;\s=]*session_token)=/.exec(owner.cookie)![1];
	await refused(
		await call('POST', '/api/auth/organization/leave', {
			payload: { organizationId: orgId },
			headers: {
				cookie: `${name}=${encodeURIComponent(sessionToken)}`,
			},
		})
	);
	const member = await prisma.member.findUniqueOrThrow({
		where: { id: provisionerId },
	});
	expect(member.role).toBe('member');
	// The allowed routes still answer.
	expect(
		(await asService(sessionToken, 'GET', '/api/v1/key-requests'))
			.statusCode
	).toBe(200);
});

test('provisioner fulfils a team_key request', async () => {
	await setKeys(owner, orgId);
	const provisioner = await signedInProvisioner();
	const membership = await asService(
		provisioner.sessionToken,
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key`,
		{ keyId: 1, publicKey: pub(2), privateWrap: WRAP }
	);
	expect(membership.statusCode).toBe(201);
	const ownerMember = await memberId(orgId, owner);
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: uuid7(),
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{
					granteeType: 'member',
					granteeId: ownerMember,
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
	expect(team.statusCode).toBe(201);
	const teamId = team.json<{ id: string }>().id;
	const addToTeam = async (member: string) => {
		const added = await api(
			'POST',
			`/api/v1/teams/${teamId}/members`,
			owner,
			{ memberId: member }
		);
		expect(added.statusCode).toBe(204);
		return prisma.keyRequest.findFirstOrThrow({
			where: { kind: 'team_key', teamId, memberId: member },
		});
	};
	// The provisioner's own wrap, from the owner.
	const forProvisioner = await addToTeam(provisioner.memberId);
	expect(
		(
			await api(
				'POST',
				`/api/v1/key-requests/${forProvisioner.id}`,
				owner,
				{
					envelope: WRAP,
				}
			)
		).statusCode
	).toBe(204);

	const bob = await account('bob');
	const bobId = await join(owner, orgId, bob, 'member');
	await setMembershipKey(bob, orgId, pub(3));
	const forBob = await addToTeam(bobId);

	const listed = await asService(
		provisioner.sessionToken,
		'GET',
		'/api/v1/key-requests'
	);
	expect(listed.statusCode).toBe(200);
	expect(listed.json<{ id: string }[]>()).toEqual([
		expect.objectContaining({
			id: forBob.id,
			kind: 'team_key',
			member: expect.objectContaining({
				memberId: bobId,
				key: { keyId: 1, publicKey: pub(3) },
			}),
		}),
	]);
	const done = await asService(
		provisioner.sessionToken,
		'POST',
		`/api/v1/key-requests/${forBob.id}`,
		{ envelope: WRAP }
	);
	expect(done.statusCode).toBe(204);
	expect(
		await prisma.teamKeyGrant.count({
			where: { teamId, granteeType: 'member', granteeId: bobId },
		})
	).toBe(1);
});

test('require2fa does not block the provisioner', async () => {
	const { sessionToken } = await signedInProvisioner();
	await prisma.instanceSetting.create({
		data: { key: 'require-2fa', value: 'true' },
	});
	try {
		const human = await api('GET', '/api/v1/sync', owner);
		expect(human.statusCode).toBe(403);
		expect(human.json<{ code: string }>().code).toBe('A-2FA');
		expect(
			(await asService(sessionToken, 'GET', '/api/v1/sync')).statusCode
		).toBe(200);
	} finally {
		await prisma.instanceSetting.deleteMany({
			where: { key: 'require-2fa' },
		});
	}
});

test('unknown or removed api token is refused', async () => {
	const expectRefused = async (token: string) => {
		const response = await openSession(token);
		expect(response.statusCode).toBe(401);
		expect(response.json<{ code: string }>().code).toBe('PV-TOK');
	};
	await expectRefused('wvapi_nope');

	const created = await createProvisioner();
	// A setup token is no api token.
	await expectRefused(created.setupToken);
	await prisma.user.deleteMany({ where: { serviceOrgId: orgId } });

	const {
		sessionToken,
		apiToken,
		memberId: provisionerId,
	} = await signedInProvisioner();
	expect((await removeMember(owner, orgId, provisionerId)).statusCode).toBe(
		200
	);
	await expectRefused(apiToken);
	// Its session went with the account.
	expect(
		(await asService(sessionToken, 'GET', '/api/v1/keys/me')).statusCode
	).toBe(401);
});

test('the session route allows 10 calls per minute and address', async () => {
	const from = (n: number) =>
		call('POST', '/api/v1/service/session', {
			remoteAddress: '10.82.0.1',
			payload: { token: `wvapi_nope${n}` },
		});
	for (let i = 0; i < 10; i++) {
		expect([i, (await from(i)).statusCode]).toEqual([i, 401]);
	}
	const limited = await from(10);
	expect([limited.statusCode, limited.json().code]).toEqual([429, 'RL']);
	// Another address is not affected.
	const other = await call('POST', '/api/v1/service/session', {
		remoteAddress: '10.82.0.2',
		payload: { token: 'wvapi_nope' },
	});
	expect(other.statusCode).toBe(401);
});

test('human sessions are unaffected', async () => {
	expect((await api('GET', '/api/v1/sync', owner)).statusCode).toBe(200);
	expect(
		(await api('GET', `/api/v1/orgs/${orgId}/members`, owner)).statusCode
	).toBe(200);
	// A person's session in the bearer header gets nothing from /api/auth:
	// the checks there read the cookie.
	const token = decodeURIComponent(
		/session_token=([^;]+)/.exec(owner.cookie)![1]
	);
	const invite = await asService(
		token,
		'POST',
		'/api/auth/organization/invite-member',
		{ email: 'eve@example.com', role: 'member', organizationId: orgId }
	);
	expect(invite.statusCode).toBe(403);
	expect(invite.json<{ code: string }>().code).toBe('PV-SVC');
	// The session token stays in the httpOnly cookie.
	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: `10.80.0.${(address++ % 250) + 1}`,
		payload: { email: 'owner@example.com', password: 'correct horse' },
	});
	expect(signedIn.statusCode).toBe(200);
	expect(signedIn.headers['set-auth-token']).toBeUndefined();
});

test('get-session is not rate limited per address', async () => {
	// Every page load reads it: many users behind one address must not get
	// 429 (the web app takes it for signed out).
	for (let i = 0; i < 150; i++) {
		const response = await call('GET', '/api/auth/get-session', {
			remoteAddress: '10.81.0.1',
			headers: { cookie: owner.cookie },
		});
		expect([i, response.statusCode]).toEqual([i, 200]);
		expect(response.json<{ user: { id: string } }>().user.id).toBe(
			owner.id
		);
	}
});
