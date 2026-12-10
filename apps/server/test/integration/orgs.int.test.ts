import { beforeEach, expect, test, vi } from 'vitest';

vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import { create as createInvite } from '../../src/services/InviteService';
import { call } from '../helpers/app';
import { cookies } from '../helpers/authFlow';

let counter = 0;
// better-auth limits sign-ups and sign-ins per address: one address per call.
const next = () => `10.9.${Math.floor(counter / 250)}.${(counter++ % 250) + 1}`;

const post = (path: string, payload: unknown, cookie?: string) =>
	call('POST', `/api/auth/${path}`, {
		remoteAddress: next(),
		payload,
		headers: cookie ? { cookie } : undefined,
	});

function signUp(
	email: string,
	extra: { inviteToken?: string; orgInvitationId?: string } = {}
) {
	return post('sign-up/email', {
		name: email,
		email,
		password: 'correct horse',
		...extra,
	});
}

/// The session cookie of a sign-up, its session past the possession proof
/// (organisation changes need it, K-PR).
async function proven(response: {
	headers: Record<string, unknown>;
	json: <T>() => T;
}) {
	const { token } = response.json<{ token: string }>();
	const { id } = await prisma.session.findUniqueOrThrow({ where: { token } });
	await prisma.sessionKeyProof.create({
		data: { sessionId: id, verifiedAt: new Date() },
	});
	return cookies(response);
}

/// The first account (instance admin) with its session cookie.
async function admin() {
	const response = await signUp('admin@example.com');
	expect(response.statusCode).toBe(200);
	return proven(response);
}

async function createOrg(cookie: string, slug = 'acme') {
	const response = await post(
		'organization/create',
		{ name: 'Acme', slug },
		cookie
	);
	expect(response.statusCode).toBe(200);
	return response.json<{ id: string }>().id;
}

async function invite(
	cookie: string,
	organizationId: string,
	email: string,
	role: unknown = 'member',
	remoteAddress = next()
) {
	return call('POST', '/api/auth/organization/invite-member', {
		remoteAddress,
		payload: { email, role, organizationId },
		headers: { cookie },
	});
}

beforeEach(async () => {
	vi.mocked(sendMail).mockClear();
	await prisma.auditEvent.deleteMany();
	await prisma.organization.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
	await prisma.instanceInvite.deleteMany();
	await prisma.instanceSetting.deleteMany({ where: { key: 'require-2fa' } });
});

test('any user with keys can create an organisation and becomes owner', async () => {
	await admin();
	const adminUser = await prisma.user.findFirstOrThrow();
	const instanceInvite = await createInvite(adminUser.id);
	const token = new URL(instanceInvite.link).searchParams.get('invite')!;
	const signedUp = await signUp('carol@example.com', { inviteToken: token });
	expect(signedUp.statusCode).toBe(200);
	const carol = await prisma.user.findUniqueOrThrow({
		where: { email: 'carol@example.com' },
	});
	expect(carol.instanceRole).toBe('user');
	await prisma.userKeys.create({
		data: { userId: carol.id, publicKey: Buffer.alloc(32, 1) },
	});

	const orgId = await createOrg(await proven(signedUp));

	const member = await prisma.member.findFirstOrThrow({
		where: { organizationId: orgId },
	});
	expect([member.userId, member.role]).toEqual([carol.id, 'owner']);
	const events = await prisma.auditEvent.findMany();
	expect(events).toHaveLength(1);
	expect(events[0]).toMatchObject({
		orgId,
		actorUserId: carol.id,
		action: 'org.create',
		targetType: 'org',
		targetId: orgId,
	});
	expect(events[0].ip).toBeTruthy();
});

test('sign-up with a pending org invitation for the same email succeeds while REGISTRATION=invite', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const invited = await invite(cookie, orgId, 'bob@example.com');
	expect(invited.statusCode).toBe(200);

	const response = await signUp('Bob@Example.com', {
		orgInvitationId: invited.json<{ id: string }>().id,
	});

	expect(response.statusCode).toBe(200);
	const bob = await prisma.user.findUniqueOrThrow({
		where: { email: 'bob@example.com' },
	});
	expect(bob.instanceRole).toBe('user');
});

test('sign-up with an org invitation for another email is 403 I-EM', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const invited = await invite(cookie, orgId, 'bob@example.com');

	const response = await signUp('eve@example.com', {
		orgInvitationId: invited.json<{ id: string }>().id,
	});

	expect([response.statusCode, response.json().code]).toEqual([403, 'I-EM']);
	expect(await prisma.user.count()).toBe(1);
});

test('sign-up with an expired or cancelled org invitation is 403 I-IV', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const expired = (await invite(cookie, orgId, 'bob@example.com')).json<{
		id: string;
	}>().id;
	await prisma.invitation.update({
		where: { id: expired },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	const cancelled = (await invite(cookie, orgId, 'dan@example.com')).json<{
		id: string;
	}>().id;
	const cancel = await post(
		'organization/cancel-invitation',
		{ invitationId: cancelled },
		cookie
	);
	expect(cancel.statusCode).toBe(200);

	for (const [email, id] of [
		['bob@example.com', expired],
		['dan@example.com', cancelled],
		['dan@example.com', 'no-such-invitation'],
	]) {
		const response = await signUp(email, { orgInvitationId: id });
		expect([response.statusCode, response.json().code]).toEqual([
			403,
			'I-IV',
		]);
	}
	expect(await prisma.user.count()).toBe(1);
});

test('sign-up without any invitation under REGISTRATION=invite stays 403 I-RQ', async () => {
	await admin();
	const response = await signUp('x@example.com');
	expect([response.statusCode, response.json().code]).toEqual([403, 'I-RQ']);
});

test('the org invitation is still pending after sign-up and can be accepted once', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const invitationId = (await invite(cookie, orgId, 'bob@example.com')).json<{
		id: string;
	}>().id;

	const signedUp = await signUp('bob@example.com', {
		orgInvitationId: invitationId,
	});
	expect(signedUp.statusCode).toBe(200);
	expect(
		(
			await prisma.invitation.findUniqueOrThrow({
				where: { id: invitationId },
			})
		).status
	).toBe('pending');

	const bobCookie = await proven(signedUp);
	const accepted = await post(
		'organization/accept-invitation',
		{ invitationId },
		bobCookie
	);
	expect(accepted.statusCode).toBe(200);
	const again = await post(
		'organization/accept-invitation',
		{ invitationId },
		bobCookie
	);
	expect(again.statusCode).toBe(400);
	const members = await prisma.member.findMany({
		where: { organizationId: orgId },
		orderBy: { createdAt: 'asc' },
	});
	expect(members.map((m) => m.role)).toEqual(['owner', 'member']);
});

test('the first account of an empty instance still becomes instance admin even with an org invitation id', async () => {
	const response = await signUp('first@example.com', {
		orgInvitationId: 'no-such-invitation',
	});
	expect(response.statusCode).toBe(200);
	expect((await prisma.user.findFirstOrThrow()).instanceRole).toBe('admin');
});

test('an invitation with role owner is refused', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const response = await invite(cookie, orgId, 'bob@example.com', 'owner');
	expect([response.statusCode, response.json().code]).toEqual([400, 'V-IP']);
	expect(await prisma.invitation.count()).toBe(0);
});

test('an invitation names exactly one role, admin or member', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	for (const role of ['admin,member', ['member', 'admin'], ['owner']]) {
		const response = await invite(cookie, orgId, 'bob@example.com', role);
		expect([response.statusCode, response.json().code]).toEqual([
			400,
			'V-IP',
		]);
	}
	expect(await prisma.invitation.count()).toBe(0);
	const admin_ = await invite(cookie, orgId, 'bob@example.com', 'admin');
	expect(admin_.statusCode).toBe(200);
});

test('invite-member is limited to 10 per minute and address', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const codes = [];
	for (let i = 0; i < 11; i++) {
		const response = await invite(
			cookie,
			orgId,
			`u${i}@example.com`,
			'member',
			'10.11.0.1'
		);
		codes.push(response.statusCode);
	}
	expect(codes).toEqual([...Array<number>(10).fill(200), 429]);
});

test('under require-2fa an account without a second factor gets 403 A-2FA on organisation endpoints', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const invitationId = (await invite(cookie, orgId, 'bob@example.com')).json<{
		id: string;
	}>().id;
	const bobCookie = await proven(
		await signUp('bob@example.com', { orgInvitationId: invitationId })
	);
	await prisma.instanceSetting.create({
		data: { key: 'require-2fa', value: 'true' },
	});

	const created = await post(
		'organization/create',
		{ name: 'Other', slug: 'other' },
		cookie
	);
	expect([created.statusCode, created.json().code]).toEqual([403, 'A-2FA']);
	const accepted = await post(
		'organization/accept-invitation',
		{ invitationId },
		bobCookie
	);
	expect([accepted.statusCode, accepted.json().code]).toEqual([403, 'A-2FA']);
	expect(await prisma.organization.count()).toBe(1);
	expect(await prisma.member.count()).toBe(1);

	// With a second factor both work.
	await prisma.user.updateMany({ data: { twoFactorEnabled: true } });
	expect(
		(
			await post(
				'organization/create',
				{ name: 'Other', slug: 'other' },
				cookie
			)
		).statusCode
	).toBe(200);
	expect(
		(
			await post(
				'organization/accept-invitation',
				{ invitationId },
				bobCookie
			)
		).statusCode
	).toBe(200);
});

test('without SMTP no invitation mail is sent and the call succeeds', async () => {
	const cookie = await admin();
	const orgId = await createOrg(cookie);
	const response = await invite(cookie, orgId, 'bob@example.com');
	expect(response.statusCode).toBe(200);
	expect(sendMail).not.toHaveBeenCalled();
});
