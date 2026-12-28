import { afterAll, beforeEach, expect, test, vi } from 'vitest';

// WireCloud mode for this whole file, with SMTP (sendMail is mocked): the
// fake runs before the app is loaded, since `globals.ts` reads the settings
// once.
const fake = await vi.hoisted(async () => {
	const { start } = await import('../helpers/fakeWireCloud');
	const started = await start();
	process.env.AUTH_MODE = 'wirecloud';
	process.env.WIRECLOUD_URL = started.url;
	process.env.WIRECLOUD_OIDC_CLIENT_ID = 'wirevault';
	process.env.WIRECLOUD_OIDC_CLIENT_SECRET = 'client-secret';
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
	return started;
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));
// Passes through; a test makes it fail once.
vi.mock('services/WireCloudSyncService', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('services/WireCloudSyncService')>();
	return { ...actual, applyContract: vi.fn(actual.applyContract) };
});

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import prisma from '../../src/database';
import { auth } from '../../src/lib/auth';
import { sendMail } from '../../src/lib/mailer';
import { applyContract } from '../../src/services/WireCloudSyncService';
import { call } from '../helpers/app';
import { proofUser } from '../helpers/proof';
import { WRAP, pub, resetDatabase } from '../helpers/org';
import {
	nextAddress as next,
	proven,
	signInThrough,
} from '../helpers/wirecloudSignIn';

/// Sign-in through WireCloud (phase 2e, task 3): OIDC against the fake, the
/// contract applied on every sign-in, refusals, the local sign-in paths
/// switched off and the 12-hour session cap.

afterAll(() => fake.stop());

beforeEach(async () => {
	await resetDatabase();
	await prisma.externalRef.deleteMany();
	await prisma.instanceSetting.deleteMany({ where: { key: 'require-2fa' } });
});

const company = (id: string, role = 'owner', name = `Company ${id}`) => ({
	company: id,
	name,
	tool_role: role,
	teams: [] as { id: string; name: string }[],
});
const contract = (...memberships: ReturnType<typeof company>[]) => ({
	ver: 1,
	memberships,
});

/// Signs `sub` in through the fake (address `<sub>@example.com`).
const signIn = (account: {
	sub: string;
	email?: string;
	wc: unknown;
	iat?: number;
	wcInUserInfoOnly?: boolean;
	withoutSid?: boolean;
}) =>
	signInThrough(fake, {
		email: `${account.sub}@example.com`,
		name: account.sub,
		...account,
	});

const hasSession = (cookie: string) => /session_token=/.test(cookie);

const userBySub = async (sub: string) => {
	const ref = await prisma.externalRef.findUnique({
		where: {
			entityType_issuer_externalId: {
				entityType: 'user',
				issuer: fake.url,
				externalId: sub,
			},
		},
	});
	return ref ? prisma.user.findUnique({ where: { id: ref.localId } }) : null;
};

const orgOf = async (companyId: string) => {
	const ref = await prisma.externalRef.findUniqueOrThrow({
		where: {
			entityType_issuer_externalId: {
				entityType: 'org',
				issuer: fake.url,
				externalId: companyId,
			},
		},
	});
	return prisma.organization.findUniqueOrThrow({
		where: { id: ref.localId },
	});
};

test('first sign-in creates the account, ref, org and membership', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	expect(signedIn.status).toBe(302);
	expect(signedIn.location).toBe('/');
	expect(hasSession(signedIn.cookie)).toBe(true);

	const user = await userBySub('ann');
	expect(user).toMatchObject({ email: 'ann@example.com', name: 'ann' });
	const org = await orgOf('c1');
	expect(org.name).toBe('Company c1');
	expect(
		await prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: org.id,
					userId: user!.id,
				},
			},
		})
	).toMatchObject({ role: 'owner', dormantAt: null });

	const session = await call('GET', '/api/auth/get-session', {
		headers: { cookie: signedIn.cookie },
	});
	expect(session.json<{ user: { id: string } }>().user.id).toBe(user!.id);
});

test('a first sign-in sends no verification mail, accepted or refused', async () => {
	vi.mocked(sendMail).mockClear();
	const accepted = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	expect(hasSession(accepted.cookie)).toBe(true);
	const refused = await signIn({
		sub: 'bob',
		wc: { ver: 1, error: 'no_grant' },
	});
	expect(refused.location).toContain('wc_error=no_grant');
	expect(sendMail).not.toHaveBeenCalled();
});

test('every sign-in takes over the picture; a read-only one keeps it', async () => {
	const image = 'data:image/webp;base64,UklGRg==';
	const wc = contract(company('c1'));
	await signIn({
		sub: 'ann',
		wc: { ...wc, images: { account: image, orgs: {} } },
	});
	expect((await userBySub('ann'))?.image).toBe(image);
	await prisma.wcPlan.updateMany({ data: { suspendedAt: new Date() } });
	await signIn({ sub: 'ann', wc: { ver: 1, error: 'no_grant' } });
	expect((await userBySub('ann'))?.image).toBe(image);
	await signIn({ sub: 'ann', wc });
	expect((await userBySub('ann'))?.image).toBeNull();
});

test('next sign-in reconciles again', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1'), company('c2')) });
	const again = await signIn({
		sub: 'ann',
		wc: contract(company('c1', 'admin', 'Renamed')),
	});
	expect(again.status).toBe(302);
	expect(hasSession(again.cookie)).toBe(true);

	const user = await userBySub('ann');
	expect(await prisma.user.count()).toBe(1);
	const member = (orgId: string) =>
		prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: orgId,
					userId: user!.id,
				},
			},
		});
	const c1 = await orgOf('c1');
	expect(c1.name).toBe('Renamed');
	expect(await member(c1.id)).toMatchObject({
		role: 'admin',
		dormantAt: null,
	});
	// Missing from the token: dormant.
	expect((await member((await orgOf('c2')).id)).dormantAt).not.toBeNull();
});

test('no_grant refuses: no session, redirect with wc_error, new empty account deleted', async () => {
	const refused = await signIn({
		sub: 'bob',
		wc: { ver: 1, error: 'no_grant' },
	});
	expect(refused.status).toBe(302);
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=no_grant'
	);
	expect(hasSession(refused.cookie)).toBe(false);
	expect(
		await prisma.user.count({ where: { email: 'bob@example.com' } })
	).toBe(0);
	expect(await prisma.session.count()).toBe(0);
	expect(
		await prisma.externalRef.count({ where: { entityType: 'user' } })
	).toBe(0);
});

test('a contract that cannot be read is refused with invalid_contract', async () => {
	const refused = await signIn({ sub: 'bob', wc: { ver: 2 } });
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=invalid_contract'
	);
	expect(hasSession(refused.cookie)).toBe(false);
});

test('only unknown roles are refused with unknown_role', async () => {
	const refused = await signIn({
		sub: 'bob',
		wc: contract(company('c1', 'auditor')),
	});
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=unknown_role'
	);
	expect(hasSession(refused.cookie)).toBe(false);
});

test('subscription_required with a suspended org signs in read-only', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const org = await orgOf('c1');
	await prisma.wcPlan.upsert({
		where: { orgId: org.id },
		create: { orgId: org.id, suspendedAt: new Date() },
		update: { suspendedAt: new Date() },
	});

	const signedIn = await signIn({
		sub: 'ann',
		wc: { ver: 1, error: 'subscription_required' },
	});
	expect(signedIn.status).toBe(302);
	expect(signedIn.location).toBe('/');
	expect(hasSession(signedIn.cookie)).toBe(true);
	const user = await userBySub('ann');
	// The suspended org keeps the membership.
	expect(
		await prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: org.id,
					userId: user!.id,
				},
			},
		})
	).toMatchObject({ role: 'owner', dormantAt: null });
});

test('an empty contract with a suspended org signs in read-only', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const org = await orgOf('c1');
	await prisma.wcPlan.upsert({
		where: { orgId: org.id },
		create: { orgId: org.id, suspendedAt: new Date() },
		update: { suspendedAt: new Date() },
	});

	const signedIn = await signIn({ sub: 'ann', wc: contract() });
	expect(signedIn.location).toBe('/');
	expect(hasSession(signedIn.cookie)).toBe(true);
	const user = await userBySub('ann');
	expect(
		await prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: org.id,
					userId: user!.id,
				},
			},
		})
	).toMatchObject({ dormantAt: null });
});

const suspend = async (orgId: string) =>
	prisma.wcPlan.upsert({
		where: { orgId },
		create: { orgId, suspendedAt: new Date() },
		update: { suspendedAt: new Date() },
	});

test('no_grant with a suspended org signs in read-only', async () => {
	await signIn({
		sub: 'ann',
		wc: contract({ ...company('c1'), teams: [{ id: 't1', name: 'Ops' }] }),
	});
	const org = await orgOf('c1');
	await suspend(org.id);

	const signedIn = await signIn({
		sub: 'ann',
		wc: { ver: 1, error: 'no_grant' },
	});
	expect(signedIn.location).toBe('/');
	expect(hasSession(signedIn.cookie)).toBe(true);
	const user = await userBySub('ann');
	expect(
		await prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: org.id,
					userId: user!.id,
				},
			},
		})
	).toMatchObject({ dormantAt: null });
	const team = await prisma.externalRef.findUniqueOrThrow({
		where: {
			entityType_issuer_externalId: {
				entityType: 'team',
				issuer: fake.url,
				externalId: 't1',
			},
		},
	});
	expect(
		await prisma.teamMember.count({
			where: { teamId: team.localId, userId: user!.id },
		})
	).toBe(1);
});

test('no_grant counts neither the suspension of an org the person is not in nor one past 30 days', async () => {
	await signIn({ sub: 'bob', wc: contract(company('c2')) });
	await suspend((await orgOf('c2')).id);
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const org = await orgOf('c1');
	await prisma.wcPlan.create({
		data: {
			orgId: org.id,
			suspendedAt: new Date(Date.now() - 30 * 86_400_000),
		},
	});

	const refused = await signIn({
		sub: 'ann',
		wc: { ver: 1, error: 'no_grant' },
	});
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=no_grant'
	);
	expect(hasSession(refused.cookie)).toBe(false);
});

test('no_grant after a real revocation is refused', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const org = await orgOf('c1');
	const user = await userBySub('ann');
	const dormant = () =>
		prisma.member.update({
			where: {
				organizationId_userId: {
					organizationId: org.id,
					userId: user!.id,
				},
			},
			data: { dormantAt: new Date() },
		});
	await dormant();
	// Org not suspended, then suspended but the person is dormant.
	for (const suspended of [false, true]) {
		if (suspended) await suspend(org.id);
		const refused = await signIn({
			sub: 'ann',
			wc: { ver: 1, error: 'no_grant' },
		});
		expect(refused.location).toBe(
			'https://vault.example.com/login?wc_error=no_grant'
		);
		expect(hasSession(refused.cookie)).toBe(false);
	}
});

test('account_suspended is refused even with a suspended org', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	await suspend((await orgOf('c1')).id);
	const refused = await signIn({
		sub: 'ann',
		wc: { ver: 1, error: 'account_suspended' },
	});
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=account_suspended'
	);
	expect(hasSession(refused.cookie)).toBe(false);
});

test('subscription_required without anything suspended is refused', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const refused = await signIn({
		sub: 'ann',
		wc: { ver: 1, error: 'subscription_required' },
	});
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=subscription_required'
	);
	expect(hasSession(refused.cookie)).toBe(false);
	// Not new: the account stays, its earlier session is gone.
	expect(await userBySub('ann')).not.toBeNull();
	expect(await prisma.session.count()).toBe(0);
});

test('existing email is not linked: wc_error=email_conflict', async () => {
	const local = await prisma.user.create({
		data: {
			id: 'local-user',
			name: 'Local',
			email: 'taken@example.com',
			emailVerified: true,
		},
	});
	const refused = await signIn({
		sub: 'eve',
		email: 'taken@example.com',
		wc: contract(company('c1')),
	});
	expect(refused.status).toBe(302);
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=email_conflict'
	);
	expect(hasSession(refused.cookie)).toBe(false);
	expect(await prisma.account.count({ where: { userId: local.id } })).toBe(0);
	expect(await prisma.member.count()).toBe(0);
});

test('local sign-in, sign-up, password reset, 2fa and organization routes answer 403 A-OFF', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const off = async (
		method: 'GET' | 'POST',
		url: string,
		payload: unknown = {}
	) => {
		const response = await call(method, url, {
			remoteAddress: next(),
			payload: method === 'POST' ? payload : undefined,
			headers: { cookie: signedIn.cookie },
		});
		expect(response.statusCode, url).toBe(403);
		expect(response.json<{ code: string }>().code, url).toBe('A-OFF');
	};
	await off('POST', '/api/auth/sign-up/email', {
		name: 'x',
		email: 'x@example.com',
		password: 'correct horse',
	});
	await off('POST', '/api/auth/sign-in/email', {
		email: 'ann@example.com',
		password: 'correct horse',
	});
	await off('POST', '/api/auth/request-password-reset', {
		email: 'ann@example.com',
	});
	await off('POST', '/api/auth/reset-password', {
		token: 'x',
		newPassword: 'correct horse battery',
	});
	await off('POST', '/api/auth/change-password', {
		currentPassword: 'a',
		newPassword: 'b',
	});
	await off('POST', '/api/auth/change-email', { newEmail: 'y@example.com' });
	await off('POST', '/api/auth/send-verification-email', {
		email: 'ann@example.com',
	});
	await off('POST', '/api/auth/two-factor/enable', { password: 'x' });
	await off('GET', '/api/auth/passkey/generate-register-options');
	await off('GET', '/api/auth/organization/list');
	await off('POST', '/api/auth/organization/create', {
		name: 'Own',
		slug: 'own',
	});
	await off('POST', '/api/auth/sso/register', {
		providerId: 'other',
		issuer: 'https://idp.example',
		domain: 'example.com',
	});
	await off('GET', '/api/v1/admin/users');
	await off('POST', '/api/v1/admin/invites', {});

	// What stays: the session and signing out.
	const session = await call('GET', '/api/auth/get-session', {
		headers: { cookie: signedIn.cookie },
	});
	expect(session.statusCode).toBe(200);
	const out = await call('POST', '/api/auth/sign-out', {
		remoteAddress: next(),
		headers: {
			cookie: signedIn.cookie,
			origin: 'https://vault.example.com',
		},
	});
	expect(out.statusCode).toBe(200);
});

test('session older than 12 hours is refused and deleted', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const user = await userBySub('ann');
	const session = await proven(user!.id);
	const sessions = () =>
		call('GET', '/api/v1/sessions', {
			headers: { cookie: signedIn.cookie },
		});
	expect((await sessions()).statusCode).toBe(200);

	await prisma.session.update({
		where: { id: session.id },
		data: { createdAt: new Date(Date.now() - 12 * 3600_000 - 60_000) },
	});
	const refused = await sessions();
	expect(refused.statusCode).toBe(401);
	expect(refused.json<{ code: string }>().code).toBe('A-NA');
	expect(await prisma.session.count({ where: { id: session.id } })).toBe(0);
});

test('an extension session older than 12 hours is refused and deleted', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const opened = await call('POST', '/api/v1/extension/sessions', {
		remoteAddress: next(),
		headers: { cookie: signedIn.cookie },
	});
	expect(opened.statusCode).toBe(201);
	const { token, sessionId } = opened.json<{
		token: string;
		sessionId: string;
	}>();
	const keys = () =>
		call('GET', '/api/v1/keys/me', {
			headers: { authorization: `Bearer ${token}` },
		});
	expect((await keys()).statusCode).toBe(404);

	await prisma.session.update({
		where: { id: sessionId },
		data: { createdAt: new Date(Date.now() - 12 * 3600_000 - 60_000) },
	});
	const refused = await keys();
	expect([refused.statusCode, refused.json().code]).toEqual([401, 'A-NA']);
	expect(await prisma.session.count({ where: { id: sessionId } })).toBe(0);
});

test('a desktop session older than 12 hours is refused and deleted', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const verifier = randomBytes(32).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	const asked = await call('POST', '/api/v1/desktop/codes', {
		remoteAddress: next(),
		headers: { cookie: signedIn.cookie },
		payload: { challenge },
	});
	expect(asked.statusCode).toBe(201);
	const opened = await call('POST', '/api/v1/desktop/sessions', {
		remoteAddress: next(),
		payload: { code: asked.json<{ code: string }>().code, verifier },
	});
	expect(opened.statusCode).toBe(201);
	const { token, sessionId } = opened.json<{
		token: string;
		sessionId: string;
	}>();
	const keys = () =>
		call('GET', '/api/v1/keys/me', {
			headers: { authorization: `Bearer ${token}` },
		});
	expect((await keys()).statusCode).toBe(404);

	await prisma.session.update({
		where: { id: sessionId },
		data: { createdAt: new Date(Date.now() - 12 * 3600_000 - 60_000) },
	});
	const refused = await keys();
	expect([refused.statusCode, refused.json().code]).toEqual([401, 'A-NA']);
	expect(await prisma.session.count({ where: { id: sessionId } })).toBe(0);
});

test('2fa policy is not enforced in wirecloud mode', async () => {
	await prisma.instanceSetting.create({
		data: { key: 'require-2fa', value: 'true' },
	});
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	await proven((await userBySub('ann'))!.id);
	const response = await call('GET', '/api/v1/sessions', {
		headers: { cookie: signedIn.cookie },
	});
	expect(response.statusCode).toBe(200);
});

test('provisioner session works in wirecloud mode', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	await proven((await userBySub('ann'))!.id);
	const orgId = (await orgOf('c1')).id;
	const asOwner = (method: 'PUT' | 'POST', url: string, payload?: unknown) =>
		call(method, url, {
			remoteAddress: next(),
			payload,
			headers: { cookie: signedIn.cookie },
		});
	expect(
		(
			await asOwner('PUT', `/api/v1/orgs/${orgId}/keys`, {
				keyId: 1,
				publicKey: pub(9),
				membership: { publicKey: pub(1), privateWrap: WRAP },
				grant: { envelope: WRAP },
			})
		).statusCode
	).toBe(201);
	const created = await asOwner('POST', `/api/v1/orgs/${orgId}/provisioner`);
	expect(created.statusCode).toBe(201);
	const keys = proofUser();
	const setUp = await call('POST', '/api/v1/service/setup', {
		remoteAddress: next(),
		payload: {
			token: created.json<{ setupToken: string }>().setupToken,
			publicKey: keys.userPublic.toString('base64'),
		},
	});
	expect(setUp.statusCode).toBe(201);
	const opened = await call('POST', '/api/v1/service/session', {
		remoteAddress: next(),
		payload: { token: setUp.json<{ apiToken: string }>().apiToken },
	});
	expect(opened.statusCode).toBe(201);
	const { sessionToken, userId } = opened.json<{
		sessionToken: string;
		userId: string;
	}>();
	// Exempt from the 12-hour cap.
	await prisma.session.updateMany({
		where: { userId },
		data: { createdAt: new Date(Date.now() - 24 * 3600_000) },
	});
	const asService = (
		method: 'GET' | 'PUT' | 'POST',
		url: string,
		payload?: unknown
	) =>
		call(method, url, {
			payload,
			headers: { authorization: `Bearer ${sessionToken}` },
		});

	expect((await asService('GET', '/api/v1/keys/me')).statusCode).toBe(200);
	const challenge = await asService(
		'POST',
		'/api/v1/keys/me/proof/challenge'
	);
	expect(challenge.statusCode).toBe(201);
	const { id, serverPublicKey, nonce } = challenge.json<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>();
	expect(
		(
			await asService('POST', '/api/v1/keys/me/proof', {
				id,
				tag: keys.userTag(serverPublicKey, nonce),
			})
		).statusCode
	).toBe(204);
	expect((await asService('GET', '/api/v1/sync')).statusCode).toBe(200);
	expect(
		(
			await asService('PUT', `/api/v1/orgs/${orgId}/membership-key`, {
				keyId: 1,
				publicKey: pub(2),
				privateWrap: WRAP,
			})
		).statusCode
	).toBe(201);
	expect((await asService('GET', '/api/v1/key-requests')).statusCode).toBe(
		200
	);
	// An unknown request: the route answers, not the session check.
	const fulfil = await asService(
		'POST',
		`/api/v1/key-requests/${randomUUID()}`,
		{ envelope: WRAP }
	);
	expect([401, 403]).not.toContain(fulfil.statusCode);
});

test('an ID token without wc is refused even when the userinfo has it', async () => {
	const refused = await signIn({
		sub: 'ann',
		wc: contract(company('c1')),
		wcInUserInfoOnly: true,
	});
	expect(refused.location).toBe(
		'https://vault.example.com/login?wc_error=invalid_contract'
	);
	expect(hasSession(refused.cookie)).toBe(false);
	expect(await prisma.user.count()).toBe(0);
});

test('every passkey and two-factor endpoint answers 403 A-OFF', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const endpoints = Object.values(auth.api)
		.map((endpoint) => endpoint as { path?: string; options?: object })
		.filter(
			({ path }) =>
				path?.startsWith('/passkey/') ||
				path?.startsWith('/two-factor/') ||
				path === '/sign-in/passkey'
		);
	expect(endpoints.length).toBeGreaterThan(10);
	for (const { path, options } of endpoints) {
		const method = [(options as { method: string | string[] }).method]
			.flat()
			.includes('GET')
			? 'GET'
			: 'POST';
		const response = await call(method, `/api/auth${path}`, {
			remoteAddress: next(),
			payload: method === 'POST' ? {} : undefined,
			headers: { cookie: signedIn.cookie },
		});
		expect([response.statusCode, response.json().code], path).toEqual([
			403,
			'A-OFF',
		]);
	}
});

test('/get-session and the other /api/auth paths end a session older than 12 hours', async () => {
	const old = new Date(Date.now() - 12 * 3600_000 - 60_000);
	const first = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	await prisma.session.updateMany({ data: { createdAt: old } });
	const session = await call('GET', '/api/auth/get-session', {
		headers: { cookie: first.cookie },
	});
	expect(session.statusCode).toBe(200);
	expect(session.json()).toBeNull();
	expect(await prisma.session.count()).toBe(0);
	// The browser drops the cookie, too.
	expect(String(session.headers['set-cookie'])).toMatch(
		/session_token=;[^,]*Max-Age=0/
	);

	const second = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	await prisma.session.updateMany({ data: { createdAt: old } });
	const accounts = await call('GET', '/api/auth/list-accounts', {
		remoteAddress: next(),
		headers: { cookie: second.cookie },
	});
	expect(accounts.statusCode).toBe(401);
	expect(await prisma.session.count()).toBe(0);

	// A new sign-in with the old cookie still in the browser works.
	const third = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	expect(hasSession(third.cookie)).toBe(true);
	const fresh = await call('GET', '/api/auth/get-session', {
		headers: { cookie: third.cookie },
	});
	expect(fresh.json<{ user: { email: string } }>().user.email).toBe(
		'ann@example.com'
	);
});

test('the WireCloud origin is not trusted for requests from the browser', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	// better-auth skips the origin check under test.
	const context = await auth.$context;
	context.skipOriginCheck = false;
	try {
		const signOut = (origin: string) =>
			call('POST', '/api/auth/sign-out', {
				remoteAddress: next(),
				headers: { cookie: signedIn.cookie, origin },
			});
		expect((await signOut(fake.url)).statusCode).toBe(403);
		expect(await prisma.session.count()).toBe(1);
		expect((await signOut('https://vault.example.com')).statusCode).toBe(
			200
		);
		expect(await prisma.session.count()).toBe(0);
		// The sign-in itself still fetches from WireCloud.
		const again = await signIn({ sub: 'ann', wc: contract(company('c1')) });
		expect(hasSession(again.cookie)).toBe(true);
	} finally {
		context.skipOriginCheck = true;
	}
});

test('an unexpected error in the sign-in leaves no session, new account or ref', async () => {
	vi.mocked(applyContract).mockRejectedValueOnce(new Error('boom'));
	const failed = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	expect(failed.status).toBe(500);
	expect(hasSession(failed.cookie)).toBe(false);
	expect(await prisma.session.count()).toBe(0);
	expect(await prisma.user.count()).toBe(0);
	expect(await prisma.externalRef.count()).toBe(0);

	// An existing account stays, without a session.
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	vi.mocked(applyContract).mockRejectedValueOnce(new Error('boom'));
	expect(
		(await signIn({ sub: 'ann', wc: contract(company('c1')) })).status
	).toBe(500);
	expect(await prisma.session.count()).toBe(0);
	expect(await userBySub('ann')).not.toBeNull();
});

test('a ref to a deleted account is dropped at the next sign-in, with an audit event', async () => {
	await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const gone = (await userBySub('ann'))!.id;
	await prisma.user.delete({ where: { id: gone } });

	const again = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	expect(hasSession(again.cookie)).toBe(true);
	expect((await userBySub('ann'))!.id).not.toBe(gone);
	expect(
		await prisma.auditEvent.findMany({
			where: { action: 'wirecloud.ref.drop' },
			select: {
				orgId: true,
				actorUserId: true,
				targetType: true,
				targetId: true,
				data: true,
			},
		})
	).toEqual([
		{
			orgId: null,
			actorUserId: null,
			targetType: 'user',
			targetId: gone,
			data: { externalId: 'ann', source: 'wirecloud' },
		},
	]);
});

test('the end-session form carries the last ID token and the client id', async () => {
	const signedIn = await signIn({ sub: 'ann', wc: contract(company('c1')) });
	const response = await call('GET', '/api/v1/wirecloud/end-session', {
		headers: { cookie: signedIn.cookie },
	});
	expect(response.statusCode).toBe(200);
	const user = await userBySub('ann');
	const account = await prisma.account.findFirstOrThrow({
		where: { userId: user!.id, providerId: 'wirecloud' },
	});
	const end = response.json<{
		endpoint: string;
		params: Record<string, string>;
	}>();
	expect(end).toEqual({
		endpoint: `${fake.oidcIssuer}/oauth2/end-session`,
		params: { id_token_hint: account.idToken, client_id: 'wirevault' },
	});
	// The fake ends the WireCloud session with it.
	expect(
		(
			await fetch(end.endpoint, {
				method: 'POST',
				body: new URLSearchParams(end.params),
			})
		).status
	).toBe(200);

	expect(
		(await call('GET', '/api/v1/wirecloud/end-session')).statusCode
	).toBe(401);
});

test('an ID token with the images of the wc claim over 16 KB goes as a form POST, too long for a GET address', async () => {
	const signedIn = await signIn({
		sub: 'ann',
		wc: {
			...contract(company('c1')),
			// WireCloud's thumbnails: base64 webp, up to 12 KB each.
			images: {
				account: 'A'.repeat(12_000),
				orgs: { c1: 'B'.repeat(12_000) },
			},
		},
	});
	const end = (
		await call('GET', '/api/v1/wirecloud/end-session', {
			headers: { cookie: signedIn.cookie },
		})
	).json<{ endpoint: string; params: Record<string, string> }>();
	expect(end.params.id_token_hint.length).toBeGreaterThan(16_384);
	const get = new URL(end.endpoint);
	for (const [key, value] of Object.entries(end.params))
		get.searchParams.set(key, value);
	expect((await fetch(get)).status).toBe(431);
	expect(
		(
			await fetch(end.endpoint, {
				method: 'POST',
				body: new URLSearchParams(end.params),
			})
		).status
	).toBe(200);
});

test('without sid in the ID token or an end_session_endpoint sign-out stays local', async () => {
	const withoutSid = await signIn({
		sub: 'ann',
		wc: contract(company('c1')),
		withoutSid: true,
	});
	const ask = (cookie: string) =>
		call('GET', '/api/v1/wirecloud/end-session', { headers: { cookie } });
	expect((await ask(withoutSid.cookie)).json()).toEqual({
		endpoint: null,
	});

	const signedIn = await signIn({ sub: 'bob', wc: contract(company('c1')) });
	const original = globalThis.fetch;
	const spy = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async (input, init) =>
			input === `${fake.oidcIssuer}/.well-known/openid-configuration`
				? Response.json({ issuer: fake.oidcIssuer })
				: original(input, init)
		);
	try {
		expect((await ask(signedIn.cookie)).json()).toEqual({
			endpoint: null,
		});
	} finally {
		spy.mockRestore();
	}
});
