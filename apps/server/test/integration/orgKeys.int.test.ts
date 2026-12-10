import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';

// With SMTP, so that the org-key-granted mail goes out (sendMail is mocked).
vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import { create as createInvite } from '../../src/services/InviteService';
import { releaseAfter } from '../../src/services/OrgService';
import { call } from '../helpers/app';
import { cookies } from '../helpers/authFlow';

type Who = { id: string; cookie: string; name: string };

let counter = 0;
// better-auth limits sign-ups and sign-ins per address: one address per call.
const next = () =>
	`10.12.${Math.floor(counter / 250)}.${(counter++ % 250) + 1}`;

const WRAP = 'wv1.x25519-xc20p.AAAA.BBBB.CCCC';
const pub = (fill: number) => Buffer.alloc(32, fill).toString('base64');

const auth = (path: string, who: Who, payload: unknown) =>
	call('POST', `/api/auth/${path}`, {
		remoteAddress: next(),
		payload,
		headers: { cookie: who.cookie },
	});

const api = (
	method: 'GET' | 'PUT' | 'PATCH' | 'POST',
	url: string,
	who: Who,
	payload?: unknown
) =>
	call(method, url, {
		remoteAddress: next(),
		payload,
		headers: { cookie: who.cookie },
	});

/// A signed-in account whose session has passed the possession proof.
async function account(name: string): Promise<Who> {
	const email = `${name}@example.com`;
	const inviter = await prisma.user.findFirst({
		where: { instanceRole: 'admin' },
	});
	const inviteToken = inviter
		? new URL((await createInvite(inviter.id)).link).searchParams.get(
				'invite'
			)!
		: undefined;
	const password = 'correct horse';
	const up = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: next(),
		payload: { name, email, password, inviteToken },
	});
	expect(up.statusCode).toBe(200);
	await prisma.user.update({
		where: { email },
		data: { emailVerified: true },
	});
	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: next(),
		payload: { email, password },
	});
	expect(signedIn.statusCode).toBe(200);
	const user = await prisma.user.findUniqueOrThrow({ where: { email } });
	const session = await prisma.session.findFirstOrThrow({
		where: { userId: user.id },
		orderBy: { createdAt: 'desc' },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: session.id, verifiedAt: new Date() },
	});
	return { id: user.id, cookie: cookies(signedIn), name };
}

async function createOrg(owner: Who) {
	const response = await auth('organization/create', owner, {
		name: 'Acme',
		slug: `acme-${randomUUID()}`,
	});
	expect(response.statusCode).toBe(200);
	return response.json<{ id: string }>().id;
}

/// Invites `who` with `role` and accepts with their session; the member id.
async function join(owner: Who, orgId: string, who: Who, role: string) {
	const invited = await auth('organization/invite-member', owner, {
		email: `${who.name}@example.com`,
		role,
		organizationId: orgId,
	});
	expect(invited.statusCode).toBe(200);
	const accepted = await auth('organization/accept-invitation', who, {
		invitationId: invited.json<{ id: string }>().id,
	});
	expect(accepted.statusCode).toBe(200);
	return memberId(orgId, who);
}

const memberId = async (orgId: string, who: Who) =>
	(
		await prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: orgId,
					userId: who.id,
				},
			},
		})
	).id;

const setKeys = (who: Who, orgId: string, membership = true) =>
	api('PUT', `/api/v1/orgs/${orgId}/keys`, who, {
		keyId: 1,
		publicKey: pub(9),
		...(membership && {
			membership: { publicKey: pub(1), privateWrap: WRAP },
		}),
		grant: { envelope: WRAP },
	});

const setMembershipKey = (who: Who, orgId: string, fill = 2) =>
	api('PUT', `/api/v1/orgs/${orgId}/membership-key`, who, {
		keyId: 1,
		publicKey: pub(fill),
		privateWrap: WRAP,
	});

const setRole = (
	owner: Who,
	orgId: string,
	member: string,
	role: string | string[]
) =>
	auth('organization/update-member-role', owner, {
		memberId: member,
		role,
		organizationId: orgId,
	});

const remove = (by: Who, orgId: string, member: string) =>
	auth('organization/remove-member', by, {
		memberIdOrEmail: member,
		organizationId: orgId,
	});

const leave = (who: Who, orgId: string) =>
	auth('organization/leave', who, { organizationId: orgId });

const keyRequests = async (who: Who) => {
	const response = await api('GET', '/api/v1/key-requests', who);
	expect(response.statusCode).toBe(200);
	return response.json<
		{
			id: string;
			orgId: string;
			kind: string;
			member?: { memberId: string; key: { publicKey: string } };
			vault?: { id: string; keyVersion: number };
			org: { keyId: number; publicKey: string };
		}[]
	>();
};

const fulfil = (who: Who, id: string) =>
	api('POST', `/api/v1/key-requests/${id}`, who, {
		envelope: WRAP,
		orgKeyId: 1,
	});

/// An org vault written straight to the database (POST /vaults with an org
/// comes with task 4): member grants and, unless `orgGrant` is false, the
/// org grant.
async function orgVault(
	orgId: string,
	grants: { memberId: string; role: string }[],
	orgGrant = true
) {
	const id = randomUUID();
	await prisma.vault.create({
		data: {
			id,
			ownerOrgId: orgId,
			name: 'wv1.xc20p.a.b',
			grants: {
				create: [
					...grants.map((g) => ({
						granteeType: 'member',
						granteeId: g.memberId,
						role: g.role,
						keyVersion: 1,
						envelope: WRAP,
					})),
					...(orgGrant
						? [
								{
									granteeType: 'org',
									granteeId: orgId,
									role: 'manage',
									keyVersion: 1,
									envelope: WRAP,
								},
							]
						: []),
				],
			},
		},
	});
	return id;
}

const events = (action: string) =>
	prisma.auditEvent.findMany({
		where: { action },
		orderBy: { createdAt: 'asc' },
	});

beforeEach(async () => {
	vi.mocked(sendMail).mockClear();
	await prisma.auditEvent.deleteMany();
	await prisma.vault.deleteMany();
	await prisma.organization.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
	await prisma.instanceInvite.deleteMany();
});

test('owner sets org keys once; second PUT is 409 O-KE; a plain member gets 403 A-NATR; a stranger gets 404 O-NF', async () => {
	const owner = await account('owner');
	const member = await account('member');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await join(owner, orgId, member, 'member');

	const created = await setKeys(owner, orgId);
	expect(created.statusCode).toBe(201);
	const ownerMember = await memberId(orgId, owner);
	expect(await prisma.orgKey.findUnique({ where: { orgId } })).toMatchObject({
		keyId: 1,
		stale: false,
		adminsSeeAllVaults: true,
	});
	expect(
		await prisma.membershipKey.findUnique({
			where: { memberId: ownerMember },
		})
	).toMatchObject({ orgId, userId: owner.id, keyId: 1, privateWrap: WRAP });
	expect(
		await prisma.orgKeyGrant.findMany({ where: { orgId } })
	).toMatchObject([{ memberId: ownerMember, keyId: 1, envelope: WRAP }]);
	// Events from the /api/v1 routes carry address and user agent.
	for (const action of [
		'org.keys.create',
		'member.key.create',
		'orgkey.grant',
	]) {
		expect(await events(action)).toMatchObject([
			{
				ip: expect.stringMatching(/^10\.12\./),
				userAgent: expect.any(String),
			},
		]);
	}

	const again = await setKeys(owner, orgId, false);
	expect([again.statusCode, again.json().code]).toEqual([409, 'O-KE']);
	const plain = await setKeys(member, orgId);
	expect([plain.statusCode, plain.json().code]).toEqual([403, 'A-NATR']);
	const foreign = await setKeys(stranger, orgId);
	expect([foreign.statusCode, foreign.json().code]).toEqual([404, 'O-NF']);
	const unknown = await setKeys(owner, 'no-such-org');
	expect([unknown.statusCode, unknown.json().code]).toEqual([404, 'O-NF']);
	expect(await prisma.membershipKey.count()).toBe(1);
});

test('setting org keys creates org_key requests for other admins that already have membership keys', async () => {
	const owner = await account('owner');
	const withKey = await account('withkey');
	const withoutKey = await account('withoutkey');
	const member = await account('member');
	const orgId = await createOrg(owner);
	const withKeyId = await join(owner, orgId, withKey, 'admin');
	const withoutKeyId = await join(owner, orgId, withoutKey, 'admin');
	await join(owner, orgId, member, 'member');
	expect((await setMembershipKey(withKey, orgId)).statusCode).toBe(201);
	expect((await setMembershipKey(member, orgId, 3)).statusCode).toBe(201);
	expect(await prisma.keyRequest.count()).toBe(0);

	// A membership key in the body while one exists: nothing is created.
	const duplicate = await setKeys(withKey, orgId);
	expect([duplicate.statusCode, duplicate.json().code]).toEqual([
		409,
		'M-KE',
	]);
	// Neither in the body nor stored.
	const missing = await setKeys(owner, orgId, false);
	expect([missing.statusCode, missing.json().code]).toEqual([409, 'M-NK']);
	expect(await prisma.orgKey.count()).toBe(0);

	expect((await setKeys(owner, orgId)).statusCode).toBe(201);
	expect(await prisma.keyRequest.findMany()).toMatchObject([
		{ orgId, kind: 'org_key', memberId: withKeyId, vaultId: '', keyId: 1 },
	]);

	// An admin who creates their membership key later gets one, too.
	expect((await setMembershipKey(withoutKey, orgId, 4)).statusCode).toBe(201);
	expect(
		(await prisma.keyRequest.findMany()).map((r) => r.memberId).sort()
	).toEqual([withKeyId, withoutKeyId].sort());
});

test('a member creates only their own membership key; a second PUT is 409 M-KE', async () => {
	const owner = await account('owner');
	const member = await account('member');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	const id = await join(owner, orgId, member, 'member');

	expect((await setMembershipKey(member, orgId)).statusCode).toBe(201);
	expect(await prisma.membershipKey.findMany()).toMatchObject([
		{ memberId: id, orgId, userId: member.id, keyId: 1, privateWrap: WRAP },
	]);
	const again = await setMembershipKey(member, orgId, 5);
	expect([again.statusCode, again.json().code]).toEqual([409, 'M-KE']);
	const foreign = await setMembershipKey(stranger, orgId);
	expect([foreign.statusCode, foreign.json().code]).toEqual([404, 'O-NF']);
	// Another member's id in the body is dropped: the key is the caller's.
	const ownerId = await memberId(orgId, owner);
	const other = await api(
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key`,
		owner,
		{ keyId: 1, publicKey: pub(6), privateWrap: WRAP, memberId: id }
	);
	expect(other.statusCode).toBe(201);
	expect(
		(
			await prisma.membershipKey.findMany({
				orderBy: { createdAt: 'asc' },
			})
		).map((k) => [k.memberId, k.publicKey[0]])
	).toEqual([
		[id, 2],
		[ownerId, 6],
	]);
	expect(await events('member.key.create')).toMatchObject([
		{ orgId, actorUserId: member.id, targetId: id },
		{ orgId, actorUserId: owner.id, targetId: ownerId },
	]);
	// No org keys yet: no requests.
	expect(await prisma.keyRequest.count()).toBe(0);
});

test('promoting a member with a membership key creates one org_key request; an admin with the org key sees it in GET /key-requests, a member does not', async () => {
	const owner = await account('owner');
	const member = await account('member');
	const other = await account('other');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const id = await join(owner, orgId, member, 'member');
	await join(owner, orgId, other, 'member');
	await setMembershipKey(member, orgId, 7);
	expect(await prisma.keyRequest.count()).toBe(0);

	expect((await setRole(owner, orgId, id, 'admin')).statusCode).toBe(200);
	// Down and up again: still one request (the unique index).
	expect((await setRole(owner, orgId, id, 'member')).statusCode).toBe(200);
	expect((await setRole(owner, orgId, id, 'admin')).statusCode).toBe(200);
	const requests = await prisma.keyRequest.findMany();
	expect(requests).toMatchObject([{ kind: 'org_key', memberId: id }]);

	expect(await keyRequests(owner)).toEqual([
		{
			id: requests[0].id,
			orgId,
			kind: 'org_key',
			keyId: 1,
			member: {
				memberId: id,
				userId: member.id,
				name: 'member',
				key: { keyId: 1, publicKey: pub(7) },
			},
			org: { keyId: 1, publicKey: pub(9) },
		},
	]);
	expect(await keyRequests(other)).toEqual([]);
	// The promoted admin has no org key grant yet: nothing to fulfil either.
	expect(await keyRequests(member)).toEqual([]);
	expect(
		(await events('member.role.update')).map((e) => [e.actorUserId, e.data])
	).toEqual(
		expect.arrayContaining([
			[owner.id, { from: 'member', to: 'admin' }],
			[owner.id, { from: 'admin', to: 'member' }],
		])
	);
	// A role is exactly one of owner, admin, member.
	const combined = await setRole(owner, orgId, id, ['admin', 'member']);
	expect([combined.statusCode, combined.json().code]).toEqual([400, 'V-IP']);
});

test('fulfilling an org_key request stores the grant, writes orgkey.grant and keyrequest.fulfill, mails the other admins', async () => {
	const owner = await account('owner');
	const admin = await account('admin2');
	const other = await account('other');
	const member = await account('member');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const adminId = await join(owner, orgId, admin, 'admin');
	await join(owner, orgId, other, 'admin');
	await join(owner, orgId, member, 'member');
	await setMembershipKey(admin, orgId, 7);
	const [request] = await prisma.keyRequest.findMany();

	// Neither a plain member nor an admin without the org key.
	for (const who of [member, other]) {
		const refused = await fulfil(who, request.id);
		expect([refused.statusCode, refused.json().code]).toEqual([
			404,
			'KR-NF',
		]);
	}
	const unknown = await fulfil(owner, randomUUID());
	expect([unknown.statusCode, unknown.json().code]).toEqual([404, 'KR-NF']);
	vi.mocked(sendMail).mockClear();

	const done = await fulfil(owner, request.id);

	expect(done.statusCode).toBe(204);
	expect(
		await prisma.orgKeyGrant.findFirst({ where: { memberId: adminId } })
	).toMatchObject({ orgId, keyId: 1, envelope: WRAP });
	expect(await prisma.keyRequest.count()).toBe(0);
	expect(
		(await events('orgkey.grant')).filter((e) => e.targetId === adminId)
	).toMatchObject([{ orgId, actorUserId: owner.id }]);
	expect(await events('keyrequest.fulfill')).toMatchObject([
		{
			orgId,
			actorUserId: owner.id,
			targetId: request.id,
			data: { kind: 'org_key', memberId: adminId },
			ip: expect.stringMatching(/^10\.12\./),
			userAgent: expect.any(String),
		},
	]);
	// Every owner and admin but the one who granted: admin2 and other.
	const mails = vi.mocked(sendMail).mock.calls;
	expect(mails.map(([to]) => to).sort()).toEqual([
		'admin2@example.com',
		'other@example.com',
	]);
	const [, subject, html] = mails[0];
	expect(subject).toBe('A member received the organisation key');
	// The fingerprint of admin2's membership key (32 bytes of 7) and the granter.
	const fingerprint = (await import('../../src/services/KeyRequestService'))
		.fingerprint;
	expect(html).toContain(fingerprint(Buffer.alloc(32, 7)));
	expect(html).toContain('owner');
	expect(await keyRequests(owner)).toEqual([]);
});

test('demoting before fulfilment makes POST /key-requests/:id answer 409 KR-GONE and deletes the request', async () => {
	const owner = await account('owner');
	const pending = await account('pending');
	const holder = await account('holder');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const pendingId = await join(owner, orgId, pending, 'admin');
	const holderId = await join(owner, orgId, holder, 'admin');
	await setMembershipKey(pending, orgId, 3);
	await setMembershipKey(holder, orgId, 4);
	const requests = await prisma.keyRequest.findMany();
	const forHolder = requests.find((r) => r.memberId === holderId)!;
	expect((await fulfil(owner, forHolder.id)).statusCode).toBe(204);
	const forPending = requests.find((r) => r.memberId === pendingId)!;

	expect((await setRole(owner, orgId, pendingId, 'member')).statusCode).toBe(
		200
	);
	expect(await keyRequests(owner)).toEqual([]);
	const gone = await fulfil(owner, forPending.id);

	expect([gone.statusCode, gone.json().code]).toEqual([409, 'KR-GONE']);
	expect(await prisma.keyRequest.count()).toBe(0);
	expect(
		await prisma.orgKeyGrant.count({ where: { memberId: pendingId } })
	).toBe(0);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(false);

	// Demoting a holder of the org key revokes it and marks the key stale.
	expect((await setRole(owner, orgId, holderId, 'member')).statusCode).toBe(
		200
	);
	expect(
		await prisma.orgKeyGrant.count({ where: { memberId: holderId } })
	).toBe(0);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
	expect(await events('orgkey.revoke')).toMatchObject([
		{ orgId, actorUserId: owner.id, targetId: holderId },
	]);
});

test('removing a member deletes membership key, member vault grants, org key grant and requests; marks their vaults keyStale and the org key stale', async () => {
	const owner = await account('owner');
	const holder = await account('holder');
	const pending = await account('pending');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const holderId = await join(owner, orgId, holder, 'admin');
	const pendingId = await join(owner, orgId, pending, 'admin');
	await setMembershipKey(holder, orgId, 3);
	await setMembershipKey(pending, orgId, 4);
	const forHolder = (await prisma.keyRequest.findMany()).find(
		(r) => r.memberId === holderId
	)!;
	await fulfil(owner, forHolder.id);
	const shared = await orgVault(orgId, [
		{ memberId: ownerId, role: 'manage' },
		{ memberId: holderId, role: 'read' },
	]);
	const untouched = await orgVault(orgId, [
		{ memberId: ownerId, role: 'manage' },
	]);

	const removed = await remove(owner, orgId, holderId);

	expect(removed.statusCode).toBe(200);
	expect(await prisma.member.count({ where: { id: holderId } })).toBe(0);
	expect(
		await prisma.membershipKey.count({ where: { memberId: holderId } })
	).toBe(0);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: holderId } })
	).toBe(0);
	expect(
		await prisma.orgKeyGrant.count({ where: { memberId: holderId } })
	).toBe(0);
	const vaults = await prisma.vault.findMany({ orderBy: { id: 'asc' } });
	// The holder of the org key could open every vault with an org grant
	// (D36 on), so those count too (2b).
	expect(Object.fromEntries(vaults.map((v) => [v.id, v.keyStale]))).toEqual({
		[shared]: true,
		[untouched]: true,
	});
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
	expect(await events('member.remove')).toMatchObject([
		{
			orgId,
			actorUserId: owner.id,
			targetType: 'member',
			targetId: holderId,
		},
	]);
	// With the old session: the organisation is gone for them.
	const members = await api('GET', `/api/v1/orgs/${orgId}/members`, holder);
	expect([members.statusCode, members.json().code]).toEqual([404, 'O-NF']);
	expect(await keyRequests(holder)).toEqual([]);

	// The open request of a removed admin goes with them.
	await prisma.orgKey.update({ where: { orgId }, data: { stale: false } });
	expect((await remove(owner, orgId, pendingId)).statusCode).toBe(200);
	expect(await prisma.keyRequest.count()).toBe(0);
	// Without an org key grant the org key does not become stale.
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(false);
});

test('leaving behaves like removing, including O-LM', async () => {
	const owner = await account('owner');
	const holder = await account('holder');
	const manager = await account('manager');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const holderId = await join(owner, orgId, holder, 'admin');
	const managerId = await join(owner, orgId, manager, 'member');
	await setMembershipKey(holder, orgId, 3);
	await setMembershipKey(manager, orgId, 4);
	await fulfil(owner, (await prisma.keyRequest.findFirstOrThrow()).id);
	const shared = await orgVault(orgId, [
		{ memberId: ownerId, role: 'manage' },
		{ memberId: holderId, role: 'write' },
	]);

	const left = await leave(holder, orgId);

	expect(left.statusCode).toBe(200);
	expect(await prisma.member.count({ where: { id: holderId } })).toBe(0);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: holderId } })
	).toBe(0);
	expect(
		await prisma.orgKeyGrant.count({ where: { memberId: holderId } })
	).toBe(0);
	expect(
		await prisma.membershipKey.count({ where: { memberId: holderId } })
	).toBe(0);
	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: shared } }))
			.keyStale
	).toBe(true);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
	expect(await events('member.leave')).toMatchObject([
		{ orgId, actorUserId: holder.id, targetId: holderId },
	]);

	// D36 off: the only member with `manage` cannot leave.
	await prisma.orgKey.update({
		where: { orgId },
		data: { adminsSeeAllVaults: false },
	});
	const sole = await orgVault(
		orgId,
		[{ memberId: managerId, role: 'manage' }],
		false
	);
	const refused = await leave(manager, orgId);
	expect([refused.statusCode, refused.json().code]).toEqual([409, 'O-LM']);
	expect(refused.json().vaultIds).toEqual([sole]);
	expect(await prisma.member.count({ where: { id: managerId } })).toBe(1);
	expect(
		await prisma.membershipKey.count({ where: { memberId: managerId } })
	).toBe(1);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: managerId } })
	).toBe(1);
	expect(await events('member.leave')).toHaveLength(1);

	// The last owner cannot leave (the plugin's rule) and keeps the keys.
	const lastOwner = await leave(owner, orgId);
	expect(lastOwner.statusCode).toBe(400);
	expect(
		await prisma.membershipKey.count({ where: { memberId: ownerId } })
	).toBe(1);
	expect(
		await prisma.orgKeyGrant.count({ where: { memberId: ownerId } })
	).toBe(1);
});

test('with adminsSeeAllVaults off, removing or leaving the last manage member of a vault is 409 O-LM', async () => {
	const owner = await account('owner');
	const first = await account('first');
	const second = await account('second');
	const reader = await account('reader');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const firstId = await join(owner, orgId, first, 'member');
	const secondId = await join(owner, orgId, second, 'member');
	const readerId = await join(owner, orgId, reader, 'member');
	for (const [who, fill] of [
		[first, 3],
		[second, 4],
		[reader, 5],
	] as const) {
		await setMembershipKey(who, orgId, fill);
	}
	const vault = await orgVault(orgId, [
		{ memberId: firstId, role: 'manage' },
		{ memberId: readerId, role: 'read' },
	]);
	expect(
		(
			await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
				adminsSeeAllVaults: false,
			})
		).statusCode
	).toBe(204);

	const refused = await remove(owner, orgId, firstId);
	expect([refused.statusCode, refused.json().code]).toEqual([409, 'O-LM']);
	expect(refused.json().vaultIds).toEqual([vault]);
	expect(await prisma.member.count({ where: { id: firstId } })).toBe(1);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: firstId } })
	).toBe(1);
	expect(await events('member.remove')).toHaveLength(0);
	// A reader is no manager: removing them is fine.
	expect((await remove(owner, orgId, readerId)).statusCode).toBe(200);

	// With a second manager the first may go; then the second is the last.
	await prisma.vaultGrant.create({
		data: {
			vaultId: vault,
			granteeType: 'member',
			granteeId: secondId,
			role: 'manage',
			keyVersion: 1,
			envelope: WRAP,
		},
	});
	expect((await remove(owner, orgId, firstId)).statusCode).toBe(200);
	const last = await leave(second, orgId);
	expect([last.statusCode, last.json().code]).toEqual([409, 'O-LM']);
	expect(await prisma.member.count({ where: { id: secondId } })).toBe(1);
});

test('policy off deletes org grants; policy on creates vault_org requests for vaults without one', async () => {
	const owner = await account('owner');
	const manager = await account('manager');
	const reader = await account('reader');
	const orgId = await createOrg(owner);
	const noKeys = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: false,
	});
	expect([noKeys.statusCode, noKeys.json().code]).toEqual([409, 'O-NK']);
	await setKeys(owner, orgId);
	const managerId = await join(owner, orgId, manager, 'member');
	const readerId = await join(owner, orgId, reader, 'member');
	const one = await orgVault(orgId, [
		{ memberId: managerId, role: 'manage' },
		{ memberId: readerId, role: 'read' },
	]);
	const two = await orgVault(orgId, [
		{ memberId: managerId, role: 'manage' },
	]);
	const plain = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, reader, {
		adminsSeeAllVaults: false,
	});
	expect([plain.statusCode, plain.json().code]).toEqual([403, 'A-NATR']);

	const off = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: false,
	});

	expect(off.statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.count({ where: { granteeType: 'org' } })
	).toBe(0);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } }))
			.adminsSeeAllVaults
	).toBe(false);
	expect(await events('org.policy.update')).toMatchObject([
		{
			orgId,
			actorUserId: owner.id,
			data: { adminsSeeAllVaults: false },
			ip: expect.stringMatching(/^10\.12\./),
		},
	]);

	const on = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: true,
	});

	expect(on.statusCode).toBe(204);
	const requests = await prisma.keyRequest.findMany();
	expect(requests.map((r) => [r.kind, r.vaultId, r.memberId]).sort()).toEqual(
		[
			['vault_org', one, ''],
			['vault_org', two, ''],
		].sort()
	);
	// The member with `manage` fulfils them; the owner without a vault grant
	// and the reader cannot.
	const forManager = await keyRequests(manager);
	expect(forManager.map((r) => r.vault?.id).sort()).toEqual(
		[one, two].sort()
	);
	expect(forManager[0]).toMatchObject({
		kind: 'vault_org',
		vault: { keyVersion: 1 },
		org: { keyId: 1, publicKey: pub(9) },
	});
	expect(await keyRequests(owner)).toEqual([]);
	expect(await keyRequests(reader)).toEqual([]);
	const byReader = await fulfil(reader, requests[0].id);
	expect([byReader.statusCode, byReader.json().code]).toEqual([404, 'KR-NF']);

	expect((await fulfil(manager, requests[0].id)).statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.findMany({ where: { granteeType: 'org' } })
	).toMatchObject([
		{
			vaultId: requests[0].vaultId,
			granteeId: orgId,
			role: 'manage',
			keyVersion: 1,
			envelope: WRAP,
		},
	]);
	// Policy off again before the second is fulfilled: the request is gone.
	await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: false,
	});
	expect(await prisma.keyRequest.count()).toBe(0);
});

test('policy off is refused with 409 O-LM and the vault ids when a vault has no manage member grant', async () => {
	const owner = await account('owner');
	const reader = await account('reader');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const readerId = await join(owner, orgId, reader, 'member');
	const orphan = await orgVault(orgId, [
		{ memberId: readerId, role: 'read' },
	]);
	await orgVault(orgId, [{ memberId: ownerId, role: 'manage' }]);

	const refused = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: false,
	});

	expect([refused.statusCode, refused.json().code]).toEqual([409, 'O-LM']);
	expect(refused.json().vaultIds).toEqual([orphan]);
	expect(
		await prisma.vaultGrant.count({ where: { granteeType: 'org' } })
	).toBe(2);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } }))
			.adminsSeeAllVaults
	).toBe(true);
});

test('deleting an org with vaults is 409 O-VE', async () => {
	const owner = await account('owner');
	const member = await account('member');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const id = await join(owner, orgId, member, 'member');
	const vault = await orgVault(orgId, [{ memberId: id, role: 'manage' }]);

	const refused = await auth('organization/delete', owner, {
		organizationId: orgId,
	});

	expect([refused.statusCode, refused.json().code]).toEqual([409, 'O-VE']);
	expect(
		await prisma.member.count({ where: { organizationId: orgId } })
	).toBe(2);
	expect(await prisma.orgKeyGrant.count()).toBe(1);

	await prisma.vault.delete({ where: { id: vault } });
	const deleted = await auth('organization/delete', owner, {
		organizationId: orgId,
	});
	expect(deleted.statusCode).toBe(200);
	expect(await prisma.organization.count()).toBe(0);
	expect(await events('org.delete')).toMatchObject([
		{
			orgId: null,
			actorUserId: owner.id,
			targetType: 'org',
			targetId: orgId,
		},
	]);
});

test('audit is readable by owner and admin only, newest first, paginated with before and limit', async () => {
	const owner = await account('owner');
	const admin = await account('admin2');
	const member = await account('member');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await join(owner, orgId, admin, 'admin');
	await join(owner, orgId, member, 'member');
	await setMembershipKey(member, orgId);
	const url = `/api/v1/orgs/${orgId}/audit`;

	const all = (await api('GET', url, owner)).json<
		{ id: string; action: string; createdAt: string }[]
	>();
	// Events of one transaction share a millisecond: compare as a set.
	expect(all.map((e) => e.action).sort()).toEqual(
		[
			'member.invite',
			'member.invite',
			'member.key.create',
			'member.key.create',
			'member.join',
			'member.join',
			'orgkey.grant',
			'org.keys.create',
			'org.create',
			// The all-members team and the two who joined it.
			'team.create',
			'team.member.add',
			'team.member.add',
		].sort()
	);
	const times = all.map((e) => Date.parse(e.createdAt));
	expect([...times].sort((a, b) => b - a)).toEqual(times);

	const pages = [];
	let before: string | undefined;
	for (;;) {
		const page = (
			await api(
				'GET',
				`${url}?limit=4${before ? `&before=${before}` : ''}`,
				admin
			)
		).json<{ id: string }[]>();
		if (page.length === 0) break;
		pages.push(page.map((e) => e.id));
		before = page.at(-1)!.id;
	}
	expect(pages.map((p) => p.length)).toEqual([4, 4, 4]);
	expect(pages.flat()).toEqual(all.map((e) => e.id));

	const plain = await api('GET', url, member);
	expect([plain.statusCode, plain.json().code]).toEqual([403, 'A-NATR']);
	const foreign = await api('GET', url, stranger);
	expect([foreign.statusCode, foreign.json().code]).toEqual([404, 'O-NF']);
	for (const query of ['limit=0', 'limit=101', `before=${randomUUID()}`]) {
		const bad = await api('GET', `${url}?${query}`, owner);
		expect([bad.statusCode, bad.json().code]).toEqual([400, 'V-IP']);
	}
});

test('PATCH policy without a fresh session is 403 A-RA', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	await prisma.session.updateMany({
		where: { userId: owner.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});

	const response = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: false,
	});

	expect([response.statusCode, response.json().code]).toEqual([403, 'A-RA']);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } }))
			.adminsSeeAllVaults
	).toBe(true);
});

test('members list shows keys to every member and the org key grant to managers only; invitations only to managers', async () => {
	const owner = await account('owner');
	const member = await account('member');
	const stranger = await account('stranger');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const id = await join(owner, orgId, member, 'member');
	const invited = await auth('organization/invite-member', owner, {
		email: 'later@example.com',
		role: 'admin',
		organizationId: orgId,
	});
	const url = `/api/v1/orgs/${orgId}/members`;

	const seen = (await api('GET', url, owner)).json<
		{ memberId: string; key: unknown; orgKeyGranted: boolean }[]
	>();
	expect(seen).toMatchObject([
		{
			userId: owner.id,
			name: 'owner',
			email: 'owner@example.com',
			role: 'owner',
			key: { keyId: 1, publicKey: pub(1) },
			orgKeyGranted: true,
		},
		{ memberId: id, role: 'member', key: null, orgKeyGranted: false },
	]);
	expect(
		(await api('GET', url, member))
			.json<{ orgKeyGranted: boolean }[]>()
			.map((m) => m.orgKeyGranted)
	).toEqual([false, false]);
	expect((await api('GET', url, stranger)).statusCode).toBe(404);

	const invitations = await api(
		'GET',
		`/api/v1/orgs/${orgId}/invitations`,
		owner
	);
	const invitationId = invited.json<{ id: string }>().id;
	expect(invitations.json()).toContainEqual({
		id: invitationId,
		email: 'later@example.com',
		role: 'admin',
		status: 'pending',
		expiresAt: expect.any(String),
		link: `https://vault.example.com/invite/org/${invitationId}`,
	});
	const plain = await api('GET', `/api/v1/orgs/${orgId}/invitations`, member);
	expect([plain.statusCode, plain.json().code]).toEqual([403, 'A-NATR']);
});

test('with D36 on, the sole manager of a vault whose org grant is still pending cannot be removed or leave (409 O-LM)', async () => {
	const owner = await account('owner');
	const manager = await account('manager');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const managerId = await join(owner, orgId, manager, 'member');
	await setMembershipKey(manager, orgId, 3);
	const policy = (adminsSeeAllVaults: boolean) =>
		api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
			adminsSeeAllVaults,
		});
	expect((await policy(false)).statusCode).toBe(204);
	// Created while D36 was off: no org grant.
	const vault = await orgVault(
		orgId,
		[{ memberId: managerId, role: 'manage' }],
		false
	);
	expect((await policy(true)).statusCode).toBe(204);
	expect(await prisma.keyRequest.findMany()).toMatchObject([
		{ kind: 'vault_org', vaultId: vault },
	]);

	const removed = await remove(owner, orgId, managerId);
	expect([removed.statusCode, removed.json().code]).toEqual([409, 'O-LM']);
	expect(removed.json().vaultIds).toEqual([vault]);
	const left = await leave(manager, orgId);
	expect([left.statusCode, left.json().code]).toEqual([409, 'O-LM']);
	expect(left.json().vaultIds).toEqual([vault]);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: managerId } })
	).toBe(1);
	expect(await prisma.keyRequest.count()).toBe(1);

	// Once the org grant exists, the manager may go.
	const [request] = await keyRequests(manager);
	expect((await fulfil(manager, request.id)).statusCode).toBe(204);
	expect((await leave(manager, orgId)).statusCode).toBe(200);
});

test('inviting and cancelling an invitation are audited without the email', async () => {
	const owner = await account('owner');
	const orgId = await createOrg(owner);
	const invited = await auth('organization/invite-member', owner, {
		email: 'later@example.com',
		role: 'admin',
		organizationId: orgId,
	});
	const invitationId = invited.json<{ id: string }>().id;
	const cancelled = await auth('organization/cancel-invitation', owner, {
		invitationId,
	});
	expect(cancelled.statusCode).toBe(200);

	for (const action of ['member.invite', 'member.invite.cancel']) {
		const [event] = await events(action);
		expect(event).toMatchObject({
			orgId,
			actorUserId: owner.id,
			targetType: 'invitation',
			targetId: invitationId,
			data: { invitationId, role: 'admin' },
			ip: expect.stringMatching(/^10\.12\./),
		});
		expect(JSON.stringify(event.data)).not.toContain('later@');
	}
});

test('a plain member cannot remove someone else, and nothing of ours changes', async () => {
	const owner = await account('owner');
	const admin = await account('admin2');
	const pending = await account('pending');
	const member = await account('member');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const adminId = await join(owner, orgId, admin, 'admin');
	await join(owner, orgId, pending, 'admin');
	await join(owner, orgId, member, 'member');
	await setMembershipKey(admin, orgId, 3);
	await setMembershipKey(pending, orgId, 4);
	const forAdmin = (await prisma.keyRequest.findMany()).find(
		(r) => r.memberId === adminId
	)!;
	await fulfil(owner, forAdmin.id);
	const vault = await orgVault(orgId, [
		{ memberId: adminId, role: 'manage' },
	]);
	const snapshot = async () => ({
		members: await prisma.member.count(),
		membershipKeys: await prisma.membershipKey.count(),
		vaultGrants: await prisma.vaultGrant.count(),
		orgKeyGrants: await prisma.orgKeyGrant.count(),
		requests: await prisma.keyRequest.count(),
		keyStale: (
			await prisma.vault.findUniqueOrThrow({ where: { id: vault } })
		).keyStale,
		stale: (await prisma.orgKey.findUniqueOrThrow({ where: { orgId } }))
			.stale,
	});
	const before = await snapshot();

	const refused = await remove(member, orgId, adminId);

	expect(refused.statusCode).toBeGreaterThanOrEqual(400);
	expect(await snapshot()).toEqual(before);
	expect(before).toMatchObject({
		requests: 1,
		keyStale: false,
		stale: false,
	});
	expect(await events('member.remove')).toHaveLength(0);
});

/// Drops (or gives back) the possession proof of every session of `who`.
const unprove = (who: Who) =>
	prisma.sessionKeyProof.deleteMany({
		where: { session: { userId: who.id } },
	});
async function prove(who: Who) {
	for (const { id } of await prisma.session.findMany({
		where: { userId: who.id },
	})) {
		await prisma.sessionKeyProof.upsert({
			where: { sessionId: id },
			create: { sessionId: id, verifiedAt: new Date() },
			update: {},
		});
	}
}

test('organisation changes without the possession proof are 403 K-PR and change nothing; with it they work; reads stay open', async () => {
	const owner = await account('owner');
	const bob = await account('bob');
	const carol = await account('carol');
	const orgId = await createOrg(owner);
	const bobId = await join(owner, orgId, bob, 'member');
	const invited = await auth('organization/invite-member', owner, {
		email: 'carol@example.com',
		role: 'member',
		organizationId: orgId,
	});
	const carolInvitation = invited.json<{ id: string }>().id;
	const other = await auth('organization/invite-member', owner, {
		email: 'dan@example.com',
		role: 'member',
		organizationId: orgId,
	});
	const danInvitation = other.json<{ id: string }>().id;
	await unprove(owner);
	await unprove(bob);
	await unprove(carol);
	const snapshot = async () => ({
		orgs: await prisma.organization.count(),
		members: await prisma.member.findMany({
			select: { id: true, role: true },
			orderBy: { id: 'asc' },
		}),
		invitations: await prisma.invitation.findMany({
			select: { id: true, status: true },
			orderBy: { id: 'asc' },
		}),
	});
	const before = await snapshot();

	const calls: [string, Who, unknown][] = [
		['organization/create', owner, { name: 'Other', slug: 'other-org' }],
		[
			'organization/invite-member',
			owner,
			{ email: 'eve@example.com', role: 'admin', organizationId: orgId },
		],
		[
			'organization/update-member-role',
			owner,
			{ memberId: bobId, role: 'admin', organizationId: orgId },
		],
		[
			'organization/cancel-invitation',
			owner,
			{ invitationId: danInvitation },
		],
		[
			'organization/accept-invitation',
			carol,
			{ invitationId: carolInvitation },
		],
		['organization/leave', bob, { organizationId: orgId }],
		[
			'organization/remove-member',
			owner,
			{ memberIdOrEmail: bobId, organizationId: orgId },
		],
		['organization/delete', owner, { organizationId: orgId }],
	];
	for (const [path, who, payload] of calls) {
		const refused = await auth(path, who, payload);
		expect([path, refused.statusCode, refused.json().code]).toEqual([
			path,
			403,
			'K-PR',
		]);
	}
	expect(await snapshot()).toEqual(before);
	expect(await events('member.leave')).toHaveLength(0);
	// Reads need no proof.
	const listed = await call('GET', '/api/auth/organization/list', {
		remoteAddress: '10.12.250.1',
		headers: { cookie: owner.cookie },
	});
	expect(listed.statusCode).toBe(200);

	await prove(owner);
	await prove(carol);
	for (const [path, who, payload] of calls) {
		if (path === 'organization/leave') continue;
		const done = await auth(path, who, payload);
		expect([path, done.statusCode]).toEqual([path, 200]);
	}
	expect(
		await prisma.organization.findMany({ select: { slug: true } })
	).toEqual([{ slug: 'other-org' }]);
});

test('the only holder of the org key cannot leave, be removed or be demoted while others stay (409 O-LK); once another admin holds it they can', async () => {
	const owner = await account('owner');
	const second = await account('second');
	const admin = await account('admin');
	const other = await account('other');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const secondId = await join(owner, orgId, second, 'admin');
	const adminId = await join(owner, orgId, admin, 'admin');
	const otherId = await join(owner, orgId, other, 'admin');
	await setMembershipKey(second, orgId, 3);
	await setMembershipKey(admin, orgId, 4);
	await setMembershipKey(other, orgId, 5);
	expect((await setRole(owner, orgId, secondId, 'owner')).statusCode).toBe(
		200
	);
	const snapshot = async () => ({
		members: await prisma.member.findMany({
			select: { id: true, role: true },
			orderBy: { id: 'asc' },
		}),
		membershipKeys: await prisma.membershipKey.count(),
		orgKeyGrants: await prisma.orgKeyGrant.count(),
		requests: await prisma.keyRequest.count(),
		stale: (await prisma.orgKey.findUniqueOrThrow({ where: { orgId } }))
			.stale,
	});
	const before = await snapshot();
	expect(before).toMatchObject({ orgKeyGrants: 1, requests: 3 });

	for (const refused of [
		await leave(owner, orgId),
		await remove(second, orgId, ownerId),
		await setRole(second, orgId, ownerId, 'member'),
	]) {
		expect([refused.statusCode, refused.json().code]).toEqual([
			409,
			'O-LK',
		]);
	}
	expect(await snapshot()).toEqual(before);

	// The org key reaches the others; now nobody is the only holder.
	for (const req of await prisma.keyRequest.findMany()) {
		expect((await fulfil(owner, req.id)).statusCode).toBe(204);
	}
	expect((await leave(admin, orgId)).statusCode).toBe(200);
	expect((await setRole(second, orgId, otherId, 'member')).statusCode).toBe(
		200
	);
	expect((await remove(second, orgId, ownerId)).statusCode).toBe(200);
	expect(
		(await prisma.orgKeyGrant.findMany({ select: { memberId: true } })).map(
			(g) => g.memberId
		)
	).toEqual([secondId]);
	expect(await prisma.member.count({ where: { id: adminId } })).toBe(0);
});

test('releaseAfter cleans up what a client created between release and the delete of the member row, and can run twice', async () => {
	const owner = await account('owner');
	const holder = await account('holder');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const holderId = await join(owner, orgId, holder, 'admin');
	await setMembershipKey(holder, orgId, 3);
	await fulfil(owner, (await prisma.keyRequest.findFirstOrThrow()).id);
	const vault = await orgVault(orgId, [
		{ memberId: ownerId, role: 'manage' },
		{ memberId: holderId, role: 'read' },
	]);
	await prisma.keyRequest.create({
		data: { orgId, kind: 'org_key', memberId: holderId, keyId: 1 },
	});
	// What the plugin's delete leaves: the cascade takes the org key grant
	// and membership key, nothing else.
	await prisma.member.delete({ where: { id: holderId } });
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(false);

	const member = { id: holderId, organizationId: orgId, userId: holder.id };
	await releaseAfter(member);
	await releaseAfter(member);

	expect(
		await prisma.vaultGrant.count({ where: { granteeId: holderId } })
	).toBe(0);
	expect(
		await prisma.keyRequest.count({ where: { memberId: holderId } })
	).toBe(0);
	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: vault } }))
			.keyStale
	).toBe(true);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(true);
});
