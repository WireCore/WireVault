import { beforeEach, expect, test, vi } from 'vitest';

// With SMTP, so that the recovery mails go out (sendMail is mocked).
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
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	auth,
	createOrg,
	grantOrgKeys,
	join,
	memberId as memberIdOf,
	pub,
	resetDatabase,
	sessionReads,
	setKeys,
	setMembershipKey,
} from '../helpers/org';
import { proofUser } from '../helpers/proof';

/// Pending account keys, recovery requests and their approval by an org
/// manager (phase 2c, task 3).

const RECOVERY = 'wv1.x25519-xc20p.AAAA.BBBB.EEEE';
const NEW_WRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';
// The user data key is sealed, not wrapped to a public key.
const DATA_KEY_WRAP = 'wv1.xc20p.AAAA.DDDD';

const codeOf = (r: { statusCode: number; json: () => { code?: string } }) => [
	r.statusCode,
	r.json().code,
];

const b64 = (bytes: number) => Buffer.alloc(bytes, 1).toString('base64');
const wrap = (label?: string) => ({
	kdfSalt: b64(16),
	kdfParams: { m: 65536, t: 3, p: 1 },
	envelope: SEALED,
	...(label ? { label } : {}),
});
const wraps = () => ({
	password: wrap(),
	recovery: Array.from({ length: 8 }, (_, i) => wrap(`CODE${i}`)),
});

/// The account key (key id 1) with a real key pair, for the proof.
async function userKeys(who: Who) {
	const keys = proofUser();
	const created = await api('POST', '/api/v1/keys/me', who, {
		publicKey: keys.userPublic.toString('base64'),
		...wraps(),
	});
	expect(created.statusCode).toBe(201);
	return keys;
}

const putPending = (who: Who, keyId = 2, fill = 7, publicKey = pub(fill)) =>
	api('PUT', '/api/v1/keys/me/pending', who, {
		keyId,
		publicKey,
		...wraps(),
		dataKeyWrap: DATA_KEY_WRAP,
	});
const cancelPending = (who: Who) =>
	api('DELETE', '/api/v1/keys/me/pending', who);
const keysOf = (who: Who) => api('GET', '/api/v1/keys/me', who);
const requestRecovery = (who: Who, orgId: string, userKeyId = 2) =>
	api('POST', `/api/v1/orgs/${orgId}/recovery-requests`, who, {
		userKeyId,
	});
const listRequests = (who: Who, orgId: string) =>
	api('GET', `/api/v1/orgs/${orgId}/recovery-requests`, who);
const approve = (who: Who, id: string, privateWrap = NEW_WRAP) =>
	api('POST', `/api/v1/recovery-requests/${id}/approve`, who, {
		privateWrap,
	});
const dropRequest = (who: Who, id: string) =>
	api('DELETE', `/api/v1/recovery-requests/${id}`, who);
const recoveryOrgs = (who: Who) =>
	api('GET', '/api/v1/keys/me/recovery-orgs', who);
const policy = (who: Who, orgId: string, recoveryEnabled: boolean) =>
	api('PATCH', `/api/v1/orgs/${orgId}/policy`, who, { recoveryEnabled });
const putRecovery = (who: Who, orgId: string, orgKeyId = 1) =>
	api('PUT', `/api/v1/orgs/${orgId}/membership-key/recovery`, who, {
		orgKeyId,
		envelope: RECOVERY,
	});

const b64key = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const idOf = (r: { json: () => { id: string } }) => r.json().id;

/// The session's possession proof, removed (signed in with the login
/// password only) or given again, for the active key or `keyId`.
async function unlocked(who: Who, on: boolean, keyId?: number) {
	const sessions = await prisma.session.findMany({
		where: { userId: who.id },
	});
	const key = await prisma.userKeys.findUnique({ where: { userId: who.id } });
	for (const { id } of sessions) {
		await prisma.sessionKeyProof.deleteMany({ where: { sessionId: id } });
		if (on) {
			await prisma.sessionKeyProof.create({
				data: {
					sessionId: id,
					verifiedAt: new Date(),
					keyId: keyId ?? key?.keyId ?? 1,
				},
			});
		}
	}
}

const stale = (who: Who) =>
	prisma.session.updateMany({
		where: { userId: who.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});

const proofsOf = (who: Who) =>
	prisma.sessionKeyProof.count({ where: { session: { userId: who.id } } });

/// An org with keys and recovery on; `members` join as plain members with a
/// membership key (32 bytes of 4) and a recovery wrap. The member ids.
async function recoveryOrg(owner: Who, members: Who[]) {
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	expect((await policy(owner, orgId, true)).statusCode).toBe(204);
	const ids: string[] = [];
	for (const who of members) {
		ids.push(await join(owner, orgId, who, 'member'));
		await setMembershipKey(who, orgId, pub(4));
		expect((await putRecovery(who, orgId)).statusCode).toBe(204);
	}
	return { orgId, ids };
}

/// owner (holder), admin (holder), member with account keys and a recovery
/// wrap.
async function setup() {
	const owner = await account('owner');
	const admin = await account('admin');
	const member = await account('member');
	const { orgId, ids } = await recoveryOrg(owner, [member]);
	const adminId = await join(owner, orgId, admin, 'admin');
	await setMembershipKey(admin, orgId, pub(3));
	await grantOrgKeys(owner);
	const keys = await userKeys(member);
	vi.mocked(sendMail).mockClear();
	return { owner, admin, member, orgId, adminId, memberId: ids[0], keys };
}

const mailsTo = () => vi.mocked(sendMail).mock.calls.map(([to]) => to);

beforeEach(async () => {
	await resetDatabase();
	vi.mocked(sendMail).mockClear();
});

test('with the login password only, a user creates a pending key (K-VER for a wrong key id); the active key stays and unlock data is unchanged; a mail goes out', async () => {
	const { member, keys } = await setup();
	const before = (await keysOf(member)).json();
	await unlocked(member, false);

	expect(codeOf(await putPending(member, 3))).toEqual([409, 'K-VER']);
	expect(codeOf(await putPending(member, 1))).toEqual([409, 'K-VER']);
	// A data key wrapped to the public key (anyone could make one) is refused.
	expect(
		(
			await api('PUT', '/api/v1/keys/me/pending', member, {
				keyId: 2,
				publicKey: pub(7),
				...wraps(),
				dataKeyWrap: WRAP,
			})
		).statusCode
	).toBe(400);
	expect(await prisma.inactiveUserKey.count()).toBe(0);
	expect(vi.mocked(sendMail)).not.toHaveBeenCalled();

	expect((await putPending(member)).statusCode).toBe(201);

	const after = (await keysOf(member)).json();
	expect(after).toMatchObject({
		keyId: 1,
		publicKey: keys.userPublic.toString('base64'),
		dataKeyWrap: null,
		wraps: before.wraps,
		pending: { keyId: 2, publicKey: pub(7) },
		sealed: [],
	});
	expect(
		await prisma.userKeyWrap.count({ where: { state: 'pending' } })
	).toBe(9);
	expect(
		await prisma.inactiveUserKey.findFirst({ where: { userId: member.id } })
	).toMatchObject({ keyId: 2, state: 'pending', dataKeyWrap: DATA_KEY_WRAP });

	expect(mailsTo()).toEqual(['member@example.com']);
	expect(vi.mocked(sendMail).mock.calls[0][1]).toBe(
		'Account recovery requested'
	);
	expect(
		await prisma.auditEvent.findFirst({
			where: { action: 'user.key.pending' },
		})
	).toMatchObject({
		orgId: null,
		actorUserId: member.id,
		targetType: 'user',
		targetId: member.id,
		data: { keyId: 2 },
	});

	// The login must be fresh.
	await stale(member);
	expect(codeOf(await putPending(member))).toEqual([403, 'A-RA']);
});

test('a second PUT pending replaces the first key, its wraps and the requests that targeted it', async () => {
	const { member, orgId } = await setup();
	expect((await putPending(member, 2, 7)).statusCode).toBe(201);
	expect((await requestRecovery(member, orgId)).statusCode).toBe(201);

	expect((await putPending(member, 2, 8)).statusCode).toBe(201);

	expect(
		(
			await prisma.inactiveUserKey.findMany({
				where: { userId: member.id },
			})
		).map((k) => [k.keyId, k.state, b64key(k.publicKey)])
	).toEqual([[2, 'pending', pub(8)]]);
	expect(
		await prisma.userKeyWrap.count({ where: { state: 'pending' } })
	).toBe(9);
	expect(await prisma.recoveryRequest.count()).toBe(0);
});

test('the member cancels the pending key with a proof of the active key; every request aimed at it is gone (RC-NF)', async () => {
	const { owner, member, orgId } = await setup();
	expect((await putPending(member)).statusCode).toBe(201);
	const id = idOf(await requestRecovery(member, orgId));

	await unlocked(member, false);
	expect(codeOf(await cancelPending(member))).toEqual([403, 'K-PR']);
	await unlocked(member, true);
	expect((await cancelPending(member)).statusCode).toBe(204);
	expect(codeOf(await cancelPending(member))).toEqual([409, 'K-PEND']);

	expect(await prisma.inactiveUserKey.count()).toBe(0);
	expect(
		await prisma.userKeyWrap.count({ where: { state: 'pending' } })
	).toBe(0);
	expect(await prisma.userKeyWrap.count({ where: { state: 'active' } })).toBe(
		9
	);
	// Deleted, so unknown: like a request of another org.
	expect(codeOf(await approve(owner, id))).toEqual([404, 'RC-NF']);
	expect(
		await prisma.auditEvent.findFirst({
			where: { action: 'user.key.pending.cancel' },
		})
	).toMatchObject({
		orgId: null,
		actorUserId: member.id,
		data: { keyId: 2 },
	});
});

test('recovery-orgs lists only orgs with recovery on and a current own recovery wrap', async () => {
	const { owner, member, orgId, memberId } = await setup();
	// Recovery on, but no own recovery wrap yet.
	const other = await createOrg(owner);
	await setKeys(owner, other);
	expect((await policy(owner, other, true)).statusCode).toBe(204);
	await join(owner, other, member, 'member');
	await setMembershipKey(member, other, pub(5));
	// Recovery off.
	const off = await createOrg(owner);
	await setKeys(owner, off);
	await join(owner, off, member, 'member');
	await setMembershipKey(member, off, pub(6));

	await unlocked(member, false);
	expect((await recoveryOrgs(member)).json()).toEqual([
		{
			orgId,
			name: 'Acme',
			orgKey: { keyId: 1, publicKey: pub(9) },
			request: null,
		},
	]);

	await unlocked(member, true);
	expect((await putRecovery(member, other)).statusCode).toBe(204);
	expect((await putPending(member)).statusCode).toBe(201);
	const id = idOf(await requestRecovery(member, orgId));
	const listed = (await recoveryOrgs(member)).json<
		{ orgId: string; request: unknown }[]
	>();
	expect(listed.map((o) => o.orgId).sort()).toEqual([orgId, other].sort());
	expect(listed.find((o) => o.orgId === orgId)?.request).toEqual({
		id,
		userKeyId: 2,
		createdAt: expect.any(String),
	});

	// A request that no longer holds (RC-GONE) is not open.
	await prisma.membershipKey.update({
		where: { memberId },
		data: { keyId: 2 },
	});
	expect(
		(await recoveryOrgs(member))
			.json<{ orgId: string; request: unknown }[]>()
			.find((o) => o.orgId === orgId)?.request
	).toBeNull();
	await prisma.membershipKey.update({
		where: { memberId },
		data: { keyId: 1 },
	});

	// A wrap to another org key id does not count.
	await prisma.membershipKey.update({
		where: { memberId },
		data: { recoveryOrgKeyId: 0 },
	});
	expect(
		(await recoveryOrgs(member)).json<{ orgId: string }[]>()
	).toMatchObject([{ orgId: other }]);
});

test('a recovery request needs recovery on and a current recovery wrap (RC-OFF, RC-NW); a new one replaces the old', async () => {
	const { owner, admin, member, orgId, memberId } = await setup();
	const stranger = await account('stranger');
	const plain = await account('plain');
	await join(owner, orgId, plain, 'member');
	await setMembershipKey(plain, orgId, pub(5));
	expect((await putPending(member)).statusCode).toBe(201);

	expect(codeOf(await requestRecovery(stranger, orgId))).toEqual([
		404,
		'O-NF',
	]);
	// No recovery wrap.
	await userKeys(plain);
	expect(codeOf(await requestRecovery(plain, orgId, 1))).toEqual([
		409,
		'RC-NW',
	]);
	// Neither the pending nor the active key.
	expect(codeOf(await requestRecovery(member, orgId, 3))).toEqual([
		409,
		'K-VER',
	]);
	vi.mocked(sendMail).mockClear();

	const first = await requestRecovery(member, orgId);
	expect(first.statusCode).toBe(201);
	expect(
		await prisma.recoveryRequest.findUniqueOrThrow({
			where: { id: idOf(first) },
		})
	).toMatchObject({ orgId, memberId, userKeyId: 2, membershipKeyId: 1 });
	// The owners and admins with the org key hear of it.
	expect(mailsTo().sort()).toEqual([
		'admin@example.com',
		'owner@example.com',
	]);
	const [, subject, html] = vi.mocked(sendMail).mock.calls[0];
	expect(subject).toBe('A member asks to recover their account');
	expect(html).toContain('member');

	// A new one replaces the old, here for the active key.
	const second = await requestRecovery(member, orgId, 1);
	expect(second.statusCode).toBe(201);
	expect(idOf(second)).not.toBe(idOf(first));
	expect(await prisma.recoveryRequest.findMany()).toMatchObject([
		{ id: idOf(second), userKeyId: 1 },
	]);
	expect(
		await prisma.auditEvent.count({
			where: { orgId, action: 'member.recovery.request' },
		})
	).toBe(2);

	await stale(member);
	expect(codeOf(await requestRecovery(member, orgId))).toEqual([403, 'A-RA']);

	expect((await policy(owner, orgId, false)).statusCode).toBe(204);
	expect(await prisma.recoveryRequest.count()).toBe(0);
	expect(codeOf(await requestRecovery(admin, orgId, 1))).toEqual([
		409,
		'RC-OFF',
	]);
});

test('only a manager holding the current org key lists and approves; the member cannot approve their own request (RC-SELF); a plain member gets 403', async () => {
	const { owner, admin, orgId, adminId } = await setup();
	const plain = await account('plain');
	await join(owner, orgId, plain, 'member');
	const keyless = await account('keyless');
	await join(owner, orgId, keyless, 'admin');
	const stranger = await account('stranger');
	// The admin is the one who lost their keys.
	await userKeys(admin);
	expect((await putRecovery(admin, orgId)).statusCode).toBe(204);
	expect((await putPending(admin)).statusCode).toBe(201);
	const id = idOf(await requestRecovery(admin, orgId));

	for (const who of [plain, keyless]) {
		expect(codeOf(await listRequests(who, orgId))).toEqual([403, 'A-NATR']);
		expect(codeOf(await approve(who, id))).toEqual([403, 'A-NATR']);
	}
	expect(codeOf(await listRequests(stranger, orgId))).toEqual([404, 'O-NF']);
	expect(codeOf(await approve(stranger, id))).toEqual([404, 'RC-NF']);
	// An unknown id answers alike: nobody outside learns which ids exist.
	const unknown = '00000000-0000-4000-8000-000000000000';
	expect(codeOf(await approve(stranger, unknown))).toEqual([404, 'RC-NF']);
	expect(codeOf(await dropRequest(stranger, id))).toEqual([404, 'RC-NF']);
	expect(codeOf(await dropRequest(stranger, unknown))).toEqual([
		404,
		'RC-NF',
	]);
	// Without the proof too: only a manager of the org is asked for it.
	await unlocked(stranger, false);
	expect(codeOf(await dropRequest(stranger, id))).toEqual([404, 'RC-NF']);
	expect(codeOf(await dropRequest(stranger, unknown))).toEqual([
		404,
		'RC-NF',
	]);
	expect(codeOf(await approve(admin, id))).toEqual([403, 'RC-SELF']);

	await unlocked(owner, false);
	expect(codeOf(await listRequests(owner, orgId))).toEqual([403, 'K-PR']);
	expect(codeOf(await approve(owner, id))).toEqual([403, 'K-PR']);
	expect(codeOf(await dropRequest(owner, id))).toEqual([403, 'K-PR']);
	await unlocked(owner, true);

	const listed = await listRequests(owner, orgId);
	expect(listed.statusCode).toBe(200);
	expect(listed.json()).toEqual([
		{
			id,
			memberId: adminId,
			userId: admin.id,
			name: 'admin',
			email: 'admin@example.com',
			createdAt: expect.any(String),
			userKey: { keyId: 2, publicKey: pub(7) },
			membershipKey: { keyId: 1, publicKey: pub(3) },
			recovery: { orgKeyId: 1, envelope: RECOVERY },
		},
	]);

	await stale(owner);
	expect(codeOf(await approve(owner, id))).toEqual([403, 'A-RA']);
	expect(await prisma.recoveryRequest.count()).toBe(1);
});

test('approving activates the pending key, seals the old key with its password and unused recovery wraps (a spent code is deleted), replaces the membership wrap and deletes every key proof of the account', async () => {
	const { owner, member, orgId, memberId, keys } = await setup();
	const { id: codeId } = await prisma.userKeyWrap.findFirstOrThrow({
		where: { userId: member.id, type: 'recovery_code' },
	});
	expect(
		(await api('POST', `/api/v1/keys/me/recovery/${codeId}/used`, member))
			.statusCode
	).toBe(204);
	expect((await putPending(member)).statusCode).toBe(201);
	const id = idOf(await requestRecovery(member, orgId));
	expect(await proofsOf(member)).toBe(1);

	expect((await approve(owner, id)).statusCode).toBe(204);

	const active = await prisma.userKeys.findUniqueOrThrow({
		where: { userId: member.id },
	});
	expect([
		active.keyId,
		b64key(active.publicKey),
		active.dataKeyWrap,
	]).toEqual([2, pub(7), DATA_KEY_WRAP]);
	expect(
		(
			await prisma.inactiveUserKey.findMany({
				where: { userId: member.id },
			})
		).map((k) => [k.keyId, k.state, b64key(k.publicKey), k.dataKeyWrap])
	).toEqual([[1, 'sealed', keys.userPublic.toString('base64'), null]]);
	const states = async (keyId: number) =>
		(
			await prisma.userKeyWrap.findMany({
				where: { userId: member.id, keyId },
			})
		).map((w) => w.state);
	// The spent code cannot open the sealed key again.
	expect(await states(1)).toEqual(Array(8).fill('sealed'));
	expect(await prisma.userKeyWrap.count({ where: { id: codeId } })).toBe(0);
	expect(await states(2)).toEqual(Array(9).fill('active'));
	expect(
		await prisma.membershipKey.findUniqueOrThrow({ where: { memberId } })
	).toMatchObject({ privateWrap: NEW_WRAP, keyId: 1 });
	expect(await proofsOf(member)).toBe(0);
	expect(await proofsOf(owner)).toBe(1);
	expect(await prisma.recoveryRequest.count()).toBe(0);

	const mine = (await keysOf(member)).json<{
		wraps: unknown[];
		sealed: { wraps: { id: string }[] }[];
	}>();
	expect(mine).toMatchObject({
		keyId: 2,
		publicKey: pub(7),
		dataKeyWrap: DATA_KEY_WRAP,
		pending: null,
		sealed: [
			{
				keyId: 1,
				publicKey: keys.userPublic.toString('base64'),
				dataKeyWrap: null,
			},
		],
	});
	expect(mine.wraps).toHaveLength(9);
	expect(mine.sealed[0].wraps).toHaveLength(8);
	expect(mine.sealed[0].wraps.find((w) => w.id === codeId)).toBeUndefined();
});

test('after the approval a session of the member with the old key gets K-PR on sync and K-PF on a new proof', async () => {
	const { owner, member, orgId, keys } = await setup();
	expect((await putPending(member)).statusCode).toBe(201);
	const id = idOf(await requestRecovery(member, orgId));
	expect((await api('GET', '/api/v1/sync', member)).statusCode).toBe(200);
	// A challenge from before the key switch, answered after it.
	const early = (
		await api('POST', '/api/v1/keys/me/proof/challenge', member)
	).json<{ id: string; serverPublicKey: string; nonce: string }>();
	const earlyRow = await prisma.keyChallenge.findUniqueOrThrow({
		where: { id: early.id },
	});

	expect((await approve(owner, id)).statusCode).toBe(204);

	expect(codeOf(await api('GET', '/api/v1/sync', member))).toEqual([
		403,
		'K-PR',
	]);
	const proof = (c: { id: string; serverPublicKey: string; nonce: string }) =>
		api('POST', '/api/v1/keys/me/proof', member, {
			id: c.id,
			tag: keys.userTag(c.serverPublicKey, c.nonce),
		});
	expect(codeOf(await proof(early))).toEqual([403, 'K-PF']);
	const challenge = (
		await api('POST', '/api/v1/keys/me/proof/challenge', member)
	).json<{ id: string; serverPublicKey: string; nonce: string }>();
	expect(codeOf(await proof(challenge))).toEqual([403, 'K-PF']);
	expect(await proofsOf(member)).toBe(0);

	// Races with the switch: a challenge for the old key stored after it
	// (createChallenge read the old key) and a proof of the old key written
	// after it (verifyProof checked before) do not unlock.
	await prisma.keyChallenge.create({ data: earlyRow });
	expect(codeOf(await proof(early))).toEqual([403, 'K-PF']);
	await unlocked(member, true, 1);
	expect(codeOf(await api('GET', '/api/v1/sync', member))).toEqual([
		403,
		'K-PR',
	]);
	// The organisation routes of the plugin check the same.
	expect(
		codeOf(
			await auth('organization/leave', member, { organizationId: orgId })
		)
	).toEqual([403, 'K-PR']);
	expect(await prisma.member.count({ where: { userId: member.id } })).toBe(1);
});

test('after the approval the member unlocks with the new key as usual', async () => {
	const { owner, member, orgId } = await setup();
	const fresh = proofUser();
	expect(
		(await putPending(member, 2, 7, fresh.userPublic.toString('base64')))
			.statusCode
	).toBe(201);
	const id = idOf(await requestRecovery(member, orgId));
	expect((await approve(owner, id)).statusCode).toBe(204);

	const c = (
		await api('POST', '/api/v1/keys/me/proof/challenge', member)
	).json<{ id: string; serverPublicKey: string; nonce: string }>();
	expect(
		(
			await api('POST', '/api/v1/keys/me/proof', member, {
				id: c.id,
				tag: fresh.userTag(c.serverPublicKey, c.nonce),
			})
		).statusCode
	).toBe(204);
	expect(
		await prisma.sessionKeyProof.findFirst({
			where: { session: { userId: member.id } },
		})
	).toMatchObject({ keyId: 2 });
	expect((await api('GET', '/api/v1/sync', member)).statusCode).toBe(200);
});

test('a second org approves onto the now active key without another key switch; its request targets the active key id', async () => {
	const { owner, member, orgId } = await setup();
	const owner2 = await account('owner2');
	const { orgId: second, ids } = await recoveryOrg(owner2, [member]);
	expect((await putPending(member)).statusCode).toBe(201);
	const first = idOf(await requestRecovery(member, orgId));
	const early = idOf(await requestRecovery(member, second));
	expect((await approve(owner, first)).statusCode).toBe(204);
	// The member unlocks with the new key.
	await unlocked(member, true);

	// The request from before the switch now targets the active key.
	expect(
		(await recoveryOrgs(member))
			.json<{ orgId: string; request: { userKeyId: number } | null }[]>()
			.find((o) => o.orgId === second)?.request
	).toMatchObject({ id: early, userKeyId: 2 });
	expect(codeOf(await requestRecovery(member, second, 3))).toEqual([
		409,
		'K-VER',
	]);
	const later = idOf(await requestRecovery(member, second, 2));
	expect(
		(await listRequests(owner2, second)).json<{ userKey: unknown }[]>()
	).toMatchObject([{ id: later, userKey: { keyId: 2, publicKey: pub(7) } }]);

	expect((await approve(owner2, later)).statusCode).toBe(204);

	expect(
		await prisma.userKeys.findUniqueOrThrow({
			where: { userId: member.id },
		})
	).toMatchObject({ keyId: 2 });
	expect(await prisma.inactiveUserKey.count()).toBe(1);
	expect(await proofsOf(member)).toBe(1);
	expect(
		await prisma.membershipKey.findUniqueOrThrow({
			where: { memberId: ids[0] },
		})
	).toMatchObject({ privateWrap: NEW_WRAP });
});

test('two approvals at the same time switch the key once: two managers on one request (one wins), two orgs on their requests (both win)', async () => {
	const { owner, admin, member, orgId, memberId, keys } = await setup();
	expect((await putPending(member)).statusCode).toBe(201);
	const id = idOf(await requestRecovery(member, orgId));
	const [win, lose] = (
		await Promise.all([approve(owner, id), approve(admin, id)])
	).sort((x, y) => x.statusCode - y.statusCode);
	expect(win.statusCode).toBe(204);
	// The loser finds the request deleted, before or after its lock wait:
	// RC-NF either way.
	expect(codeOf(lose)).toEqual([404, 'RC-NF']);
	expect(
		(
			await prisma.inactiveUserKey.findMany({
				where: { userId: member.id },
			})
		).map((k) => [k.keyId, k.state, b64key(k.publicKey)])
	).toEqual([[1, 'sealed', keys.userPublic.toString('base64')]]);
	expect(
		await prisma.membershipKey.findUniqueOrThrow({ where: { memberId } })
	).toMatchObject({ privateWrap: NEW_WRAP });

	// A new pending key, asked through two orgs, approved by both at once.
	await unlocked(member, true);
	const owner2 = await account('owner2');
	const { orgId: second, ids } = await recoveryOrg(owner2, [member]);
	expect((await putPending(member, 3, 8)).statusCode).toBe(201);
	const first = idOf(await requestRecovery(member, orgId, 3));
	const other = idOf(await requestRecovery(member, second, 3));
	const wraps = await Promise.all([
		approve(owner, first, 'wv1.x25519-xc20p.AAAA.BBBB.FFFF'),
		approve(owner2, other, 'wv1.x25519-xc20p.AAAA.BBBB.GGGG'),
	]);
	expect(wraps.map((r) => r.statusCode)).toEqual([204, 204]);
	expect(
		await prisma.userKeys.findUniqueOrThrow({
			where: { userId: member.id },
		})
	).toMatchObject({ keyId: 3 });
	expect(
		(
			await prisma.inactiveUserKey.findMany({
				where: { userId: member.id },
				orderBy: { keyId: 'asc' },
			})
		).map((k) => [k.keyId, k.state])
	).toEqual([
		[1, 'sealed'],
		[2, 'sealed'],
	]);
	expect(
		(
			await prisma.membershipKey.findMany({
				where: { memberId: { in: [memberId, ids[0]] } },
			})
		)
			.map((k) => k.privateWrap)
			.sort()
	).toEqual([
		'wv1.x25519-xc20p.AAAA.BBBB.FFFF',
		'wv1.x25519-xc20p.AAAA.BBBB.GGGG',
	]);
});

test('a request becomes RC-GONE when the membership key or the recovery org key id changed or the target key is gone; RC-NF once the member left', async () => {
	const { owner, member, orgId, memberId, adminId } = await setup();
	expect((await putPending(member)).statusCode).toBe(201);
	const gone = async (id: string) => {
		expect(codeOf(await approve(owner, id))).toEqual([409, 'RC-GONE']);
		expect(
			await prisma.recoveryRequest.findUnique({ where: { id } })
		).toBeNull();
	};

	// The membership key changed (a membership rotation).
	let id = idOf(await requestRecovery(member, orgId));
	await prisma.membershipKey.update({
		where: { memberId },
		data: { keyId: 2 },
	});
	await gone(id);
	await prisma.membershipKey.update({
		where: { memberId },
		data: { keyId: 1 },
	});

	// The org key rotated and the member wrapped again to the new one: the
	// request stays gone.
	id = idOf(await requestRecovery(member, orgId));
	expect(
		(
			await auth('organization/update-member-role', owner, {
				memberId: adminId,
				role: 'member',
				organizationId: orgId,
			})
		).statusCode
	).toBe(200);
	expect(
		(
			await api('POST', `/api/v1/orgs/${orgId}/keys/rekey`, owner, {
				keyId: 2,
				publicKey: pub(11),
				grants: [
					{
						memberId: await memberIdOf(orgId, owner),
						keyId: 1,
						envelope: WRAP,
					},
				],
			})
		).statusCode
	).toBe(204);
	expect((await putRecovery(member, orgId, 2)).statusCode).toBe(204);
	expect((await listRequests(owner, orgId)).json()).toEqual([]);
	await gone(id);

	// The target key is neither pending nor active: a recovery through
	// another org sealed the active key the request targets.
	id = idOf(await requestRecovery(member, orgId, 1));
	const owner2 = await account('owner2');
	const { orgId: second } = await recoveryOrg(owner2, [member]);
	const elsewhere = idOf(await requestRecovery(member, second));
	expect((await approve(owner2, elsewhere)).statusCode).toBe(204);
	await gone(id);

	// The member left.
	await unlocked(member, true);
	id = idOf(await requestRecovery(member, orgId));
	expect(
		(await auth('organization/leave', member, { organizationId: orgId }))
			.statusCode
	).toBe(200);
	// The request went with the member row: unknown now.
	expect(codeOf(await approve(owner, id))).toEqual([404, 'RC-NF']);
	expect(
		await prisma.recoveryRequest.findUnique({ where: { id } })
	).toBeNull();
});

test('approve writes member.recovery.approve and mails the member; reject and cancel write their actions', async () => {
	const { owner, admin, member, orgId, memberId } = await setup();
	expect((await putPending(member)).statusCode).toBe(201);

	// Rejected by a manager with the org key.
	let id = idOf(await requestRecovery(member, orgId));
	const plain = await account('plain');
	await join(owner, orgId, plain, 'member');
	expect(codeOf(await dropRequest(plain, id))).toEqual([403, 'A-NATR']);
	expect((await dropRequest(admin, id)).statusCode).toBe(204);
	expect(codeOf(await dropRequest(admin, id))).toEqual([404, 'RC-NF']);

	// Cancelled by the member, without the proof.
	id = idOf(await requestRecovery(member, orgId));
	await unlocked(member, false);
	expect((await dropRequest(member, id)).statusCode).toBe(204);

	id = idOf(await requestRecovery(member, orgId));
	vi.mocked(sendMail).mockClear();
	// Rate limit key, fresh sign-in and proof share one session lookup.
	expect(
		await sessionReads(async () =>
			expect((await approve(owner, id)).statusCode).toBe(204)
		)
	).toBe(1);
	expect(mailsTo()).toEqual(['member@example.com']);
	const [, subject, html] = vi.mocked(sendMail).mock.calls[0];
	expect(subject).toBe('Your account was recovered');
	expect(html).toContain('Acme');
	expect(html).toContain('owner');

	const events = await prisma.auditEvent.findMany({
		where: {
			orgId,
			action: {
				in: [
					'member.recovery.reject',
					'member.recovery.cancel',
					'member.recovery.approve',
				],
			},
		},
		orderBy: { createdAt: 'asc' },
	});
	expect(events).toMatchObject([
		{
			action: 'member.recovery.reject',
			actorUserId: admin.id,
			targetType: 'member',
			targetId: memberId,
		},
		{
			action: 'member.recovery.cancel',
			actorUserId: member.id,
			targetType: 'member',
			targetId: memberId,
		},
		{
			action: 'member.recovery.approve',
			actorUserId: owner.id,
			targetType: 'member',
			targetId: memberId,
			data: { userKeyId: 2, keySwitched: true },
		},
	]);
	expect(JSON.stringify(events)).not.toContain(NEW_WRAP);
});

test('PUT pending and recovery-requests are rate limited per route', async () => {
	const { owner, member, orgId } = await setup();
	const codes = async (
		send: () => Promise<{ statusCode: number }>,
		n: number
	) => {
		const out: number[] = [];
		for (let i = 0; i < n; i++) out.push((await send()).statusCode);
		return out;
	};
	expect(await codes(() => putPending(member), 6)).toEqual([
		...Array<number>(5).fill(201),
		429,
	]);
	expect(await codes(() => requestRecovery(member, orgId), 6)).toEqual([
		...Array<number>(5).fill(201),
		429,
	]);
	const id = (await prisma.recoveryRequest.findFirstOrThrow()).id;
	expect(await codes(() => approve(owner, id, 'not-a-wrap'), 11)).toEqual([
		...Array<number>(10).fill(400),
		429,
	]);
});
