import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { create as createInvite } from '../../src/services/InviteService';
import { call } from '../helpers/app';
import { cookies, totp } from '../helpers/authFlow';
import { softwareAuthenticator } from '../helpers/webauthn';

const ORIGIN = 'https://vault.example.com';
const RP_ID = 'vault.example.com';
const credentials = { email: 'a@example.com', password: 'correct horse' };
let ip = 0;
// Sign-in is limited per address, so every call gets its own.
const next = () => `10.8.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`;

const send = (
	method: 'GET' | 'POST' | 'PUT',
	url: string,
	payload?: unknown,
	cookie = ''
) =>
	call(method, url, {
		remoteAddress: next(),
		payload,
		headers: cookie ? { cookie } : undefined,
	});
const post = (path: string, payload: unknown, cookie = '') =>
	send('POST', `/api/auth/${path}`, payload, cookie);

/// A new account (the first one is the admin), signed in.
async function signUp(email = credentials.email) {
	const response = await post('sign-up/email', {
		name: 'a',
		email,
		password: credentials.password,
	});
	expect(response.statusCode).toBe(200);
	return cookies(response);
}

/// Registers `authenticator` as a passkey of the signed-in account.
async function addPasskey(
	cookie: string,
	authenticator = softwareAuthenticator(ORIGIN, RP_ID)
) {
	const options = await send(
		'GET',
		'/api/auth/passkey/generate-register-options',
		undefined,
		cookie
	);
	expect(options.statusCode).toBe(200);
	const jar = cookies(options, cookie);
	const verified = await post(
		'passkey/verify-registration',
		{
			response: authenticator.register(
				options.json<{ challenge: string }>().challenge
			),
		},
		jar
	);
	expect(verified.statusCode).toBe(200);
	return { authenticator, id: verified.json<{ id: string }>().id };
}

/// Enables TOTP (confirmed) on the signed-in account.
async function addTotp(cookie: string) {
	const enabled = await post(
		'two-factor/enable',
		{ password: credentials.password },
		cookie
	);
	expect(enabled.statusCode).toBe(200);
	const verified = await post(
		'two-factor/verify-totp',
		{ code: totp(enabled.json<{ totpURI: string }>().totpURI) },
		cookie
	);
	expect(verified.statusCode).toBe(200);
	return cookies(verified, cookie);
}

const setRequired = (value: boolean) =>
	prisma.instanceSetting.upsert({
		where: { key: 'require-2fa' },
		create: { key: 'require-2fa', value: String(value) },
		update: { value: String(value) },
	});

beforeEach(async () => {
	await prisma.instanceSetting.deleteMany({ where: { key: 'require-2fa' } });
	await prisma.twoFactor.deleteMany();
	await prisma.passkey.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

test('passkey registration and sign-in with a software authenticator (P-256, attestation none, user verification)', async () => {
	const cookie = await signUp();
	const options = await send(
		'GET',
		'/api/auth/passkey/generate-register-options',
		undefined,
		cookie
	);
	expect(options.json().rp.id).toBe(RP_ID);
	expect(options.json().authenticatorSelection.userVerification).toBe(
		'required'
	);
	const { authenticator } = await addPasskey(cookie);
	expect(await prisma.passkey.count()).toBe(1);

	// A new device: no session, only the passkey.
	await prisma.session.deleteMany();
	const challenge = await send(
		'GET',
		'/api/auth/passkey/generate-authenticate-options'
	);
	expect(challenge.json().userVerification).toBe('required');
	const signedIn = await post(
		'passkey/verify-authentication',
		{
			response: authenticator.authenticate(
				challenge.json<{ challenge: string }>().challenge
			),
		},
		cookies(challenge)
	);
	expect(signedIn.statusCode).toBe(200);
	expect(cookies(signedIn)).toContain('session_token');
	expect(await prisma.session.count()).toBe(1);

	// A replayed challenge does not work twice.
	const replay = await post(
		'passkey/verify-authentication',
		{
			response: authenticator.authenticate(
				challenge.json<{ challenge: string }>().challenge
			),
		},
		cookies(challenge)
	);
	expect(replay.statusCode).toBe(400);
});

/// Password sign-in on a new device (no session cookie).
const passwordSignIn = () => post('sign-in/email', credentials);

test('an account with a passkey and without totp cannot sign in with the password alone (403 A-PK, no session); the passkey still works', async () => {
	const cookie = await signUp();
	const { authenticator } = await addPasskey(cookie);
	await prisma.session.deleteMany();

	const refused = await passwordSignIn();
	expect(refused.statusCode).toBe(403);
	expect(refused.json().code).toBe('A-PK');
	expect(cookies(refused)).not.toContain('session_token');
	expect(await prisma.session.count()).toBe(0);

	const challenge = await send(
		'GET',
		'/api/auth/passkey/generate-authenticate-options'
	);
	const signedIn = await post(
		'passkey/verify-authentication',
		{
			response: authenticator.authenticate(
				challenge.json<{ challenge: string }>().challenge
			),
		},
		cookies(challenge)
	);
	expect(signedIn.statusCode).toBe(200);
	expect(await prisma.session.count()).toBe(1);
});

test('password sign-in is unchanged for an account without any factor and for one with totp (twoFactorRedirect)', async () => {
	await signUp();
	await prisma.session.deleteMany();
	const plain = await passwordSignIn();
	expect(plain.statusCode).toBe(200);
	expect(cookies(plain)).toContain('session_token');
	expect(await prisma.session.count()).toBe(1);

	// Totp and a passkey: the totp step, not A-PK.
	await addPasskey(await addTotp(cookies(plain)));
	await prisma.session.deleteMany();
	const withTotp = await passwordSignIn();
	expect(withTotp.statusCode).toBe(200);
	expect(withTotp.json().twoFactorRedirect).toBe(true);
	expect(await prisma.session.count()).toBe(0);
});

test('an assertion without the user-verification flag is rejected', async () => {
	const cookie = await signUp();
	const { authenticator } = await addPasskey(cookie);
	await prisma.session.deleteMany();
	const challenge = await send(
		'GET',
		'/api/auth/passkey/generate-authenticate-options'
	);
	const refused = await post(
		'passkey/verify-authentication',
		{
			response: authenticator.authenticate(
				challenge.json<{ challenge: string }>().challenge,
				false
			),
		},
		cookies(challenge)
	);
	expect(refused.statusCode).toBeGreaterThanOrEqual(400);
	expect(await prisma.session.count()).toBe(0);
});

test('adding a passkey needs a session at most 10 minutes old (A-RA) and may not open a session', async () => {
	const cookie = await signUp();
	const authenticator = softwareAuthenticator(ORIGIN, RP_ID);
	const register = () =>
		send(
			'GET',
			'/api/auth/passkey/generate-register-options',
			undefined,
			cookie
		);

	// createSession is refused outright, with no new session cookie.
	const options = await register();
	const jar = cookies(options, cookie);
	const withSession = await post(
		'passkey/verify-registration',
		{
			response: authenticator.register(
				options.json<{ challenge: string }>().challenge
			),
			createSession: true,
		},
		jar
	);
	expect(withSession.statusCode).toBe(400);
	expect(cookies(withSession, jar)).toBe(jar);
	expect(await prisma.passkey.count()).toBe(0);

	// An old session passes better-auth's own limit (a day) but not ours.
	await prisma.session.updateMany({
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	const old = await register();
	expect(old.statusCode).toBe(403);
	expect(old.json().code).toBe('A-RA');
	const oldVerify = await post(
		'passkey/verify-registration',
		{ response: authenticator.register('x') },
		jar
	);
	expect(oldVerify.statusCode).toBe(403);
	expect(oldVerify.json().code).toBe('A-RA');
	expect(await prisma.passkey.count()).toBe(0);
});

test('passkeys can be listed, renamed and deleted', async () => {
	const cookie = await signUp();
	const { id } = await addPasskey(cookie);
	await addPasskey(cookie);

	const renamed = await post(
		'passkey/update-passkey',
		{ id, name: 'laptop' },
		cookie
	);
	expect(renamed.statusCode).toBe(200);
	const listed = await send(
		'GET',
		'/api/auth/passkey/list-user-passkeys',
		undefined,
		cookie
	);
	expect(listed.json()).toHaveLength(2);
	expect(listed.json<{ name: string }[]>().map((p) => p.name)).toContain(
		'laptop'
	);
	const deleted = await post('passkey/delete-passkey', { id }, cookie);
	expect(deleted.statusCode).toBe(200);
	expect(await prisma.passkey.count()).toBe(1);
});

test('with require-2fa on, an account without 2fa gets A-2FA on the api; setup routes stay open; after enabling totp the same session passes', async () => {
	const cookie = await signUp();
	await setRequired(true);

	const blocked = await send('GET', '/api/v1/keys/me', undefined, cookie);
	expect(blocked.statusCode).toBe(403);
	expect(blocked.json().code).toBe('A-2FA');
	for (const url of ['/api/v1/sync', '/api/v1/admin/users']) {
		const response = await send('GET', url, undefined, cookie);
		expect(response.json().code, url).toBe('A-2FA');
	}
	expect((await send('GET', '/api/v1/instance')).json().require2fa).toBe(
		true
	);
	expect(
		(await send('GET', '/api/auth/get-session', undefined, cookie))
			.statusCode
	).toBe(200);

	const jar = await addTotp(cookie);
	const open = await send('GET', '/api/v1/keys/me', undefined, jar);
	expect(open.json().code).not.toBe('A-2FA');
});

test('a passkey alone satisfies require-2fa', async () => {
	const cookie = await signUp();
	await setRequired(true);
	await addPasskey(cookie);
	const response = await send('GET', '/api/v1/keys/me', undefined, cookie);
	expect(response.json().code).not.toBe('A-2FA');
});

test('deleting the last passkey or disabling totp as the last factor under require-2fa → 403 A-2FL', async () => {
	let cookie = await signUp();
	const { id } = await addPasskey(cookie);
	await setRequired(true);

	// Passkey only: it is the last factor.
	let refused = await post('passkey/delete-passkey', { id }, cookie);
	expect(refused.statusCode).toBe(403);
	expect(refused.json().code).toBe('A-2FL');
	expect(await prisma.passkey.count()).toBe(1);

	// Passkey and totp: the totp may go, the passkey then is the last one.
	cookie = await addTotp(cookie);
	const disabled = await post(
		'two-factor/disable',
		{ password: credentials.password },
		cookie
	);
	expect(disabled.statusCode).toBe(200);
	cookie = cookies(disabled, cookie);
	refused = await post('passkey/delete-passkey', { id }, cookie);
	expect(refused.json().code).toBe('A-2FL');

	// Totp only.
	await prisma.passkey.deleteMany();
	cookie = await addTotp(cookie);
	refused = await post(
		'two-factor/disable',
		{ password: credentials.password },
		cookie
	);
	expect(refused.statusCode).toBe(403);
	expect(refused.json().code).toBe('A-2FL');
	expect(await prisma.twoFactor.count()).toBe(1);

	// Without the requirement everything may go.
	await setRequired(false);
	const free = await post(
		'two-factor/disable',
		{ password: credentials.password },
		cookie
	);
	expect(free.statusCode).toBe(200);
});

test('admin without own 2fa cannot enable require-2fa (409 A-2FS); with 2fa and a fresh session he can', async () => {
	const cookie = await signUp();
	let response = await send(
		'PUT',
		'/api/v1/admin/settings/require-2fa',
		{ enabled: true },
		cookie
	);
	expect(response.statusCode).toBe(409);
	expect(response.json().code).toBe('A-2FS');

	await addPasskey(cookie);
	response = await send(
		'PUT',
		'/api/v1/admin/settings/require-2fa',
		{ enabled: true },
		cookie
	);
	expect(response.statusCode).toBe(204);
	expect((await send('GET', '/api/v1/instance')).json().require2fa).toBe(
		true
	);
});

/// A second account with every kind of second-factor data and a session.
async function seedVictim() {
	const user = await prisma.user.create({
		data: {
			id: 'victim',
			name: 'v',
			email: 'v@example.com',
			twoFactorEnabled: true,
		},
	});
	await prisma.twoFactor.create({
		data: { id: 'tf', userId: user.id, secret: 's', backupCodes: 'b' },
	});
	await prisma.passkey.create({
		data: {
			id: 'pk',
			userId: user.id,
			publicKey: 'k',
			credentialID: 'c',
			counter: 0,
			deviceType: 'singleDevice',
			backedUp: false,
		},
	});
	await prisma.session.create({
		data: {
			id: 's1',
			userId: user.id,
			token: 't',
			expiresAt: new Date(Date.now() + 60_000),
		},
	});
	return user;
}

test('admin reset-2fa clears totp, backup codes and passkeys and ends the sessions; on oneself 400 V-IP', async () => {
	const cookie = await signUp();
	const admin = await prisma.user.findFirstOrThrow({
		where: { email: credentials.email },
	});
	await seedVictim();

	const own = await send(
		'POST',
		`/api/v1/admin/users/${admin.id}/reset-2fa`,
		undefined,
		cookie
	);
	expect(own.statusCode).toBe(400);
	expect(own.json().code).toBe('V-IP');

	const response = await send(
		'POST',
		'/api/v1/admin/users/victim/reset-2fa',
		undefined,
		cookie
	);
	expect(response.statusCode).toBe(204);
	expect(await prisma.twoFactor.count({ where: { userId: 'victim' } })).toBe(
		0
	);
	expect(await prisma.passkey.count({ where: { userId: 'victim' } })).toBe(0);
	expect(await prisma.session.count({ where: { userId: 'victim' } })).toBe(0);
	expect(
		(await prisma.user.findUniqueOrThrow({ where: { id: 'victim' } }))
			.twoFactorEnabled
	).toBe(false);
	// The admin's own session is untouched.
	expect(await prisma.session.count({ where: { userId: admin.id } })).toBe(1);
});

const run = promisify(execFile);

test('reset-2fa script resets by email and fails cleanly for an unknown email', async () => {
	await seedVictim();
	const script = ['tsx', 'src/scripts/reset-2fa.ts'];

	const ok = await run('npx', [...script, 'v@example.com']);
	expect(ok.stdout.trim().split('\n')).toHaveLength(1);
	expect(ok.stdout).toContain('v@example.com');
	expect(await prisma.twoFactor.count()).toBe(0);
	expect(await prisma.passkey.count()).toBe(0);
	expect(await prisma.session.count()).toBe(0);

	await expect(
		run('npx', [...script, 'nobody@example.com'])
	).rejects.toMatchObject({ code: 1 });
});

test('reset-2fa script finds the account whatever the case of the email', async () => {
	await seedVictim();
	await run('npx', ['tsx', 'src/scripts/reset-2fa.ts', 'V@Example.COM']);
	expect(await prisma.twoFactor.count()).toBe(0);
	expect(await prisma.session.count()).toBe(0);
});

test('a passkey sign-in ends the previous session of the same account, not one of another account', async () => {
	const cookie = await signUp();
	const { authenticator } = await addPasskey(cookie);
	const tokenOf = (jar: string) =>
		/session_token=([^.;]+)/.exec(decodeURIComponent(jar))?.[1];
	const signInWith = async (jar: string) => {
		const challenge = await send(
			'GET',
			'/api/auth/passkey/generate-authenticate-options',
			undefined,
			jar
		);
		const response = await post(
			'passkey/verify-authentication',
			{
				response: authenticator.authenticate(
					challenge.json<{ challenge: string }>().challenge
				),
			},
			cookies(challenge, jar)
		);
		expect(response.statusCode).toBe(200);
		return cookies(response, jar);
	};

	const jar = await signInWith(cookie);
	const sessions = await prisma.session.findMany();
	expect(sessions.map((s) => s.token)).toEqual([tokenOf(jar)]);
	expect(tokenOf(jar)).not.toBe(tokenOf(cookie));

	// The cookie of another account stays valid.
	const admin = await prisma.user.findFirstOrThrow();
	const { link } = await createInvite(admin.id);
	const b = await post('sign-up/email', {
		name: 'b',
		email: 'b@example.com',
		password: credentials.password,
		inviteToken: new URL(link).searchParams.get('invite'),
	});
	expect(b.statusCode).toBe(200);
	const other = cookies(b);
	await signInWith(other);
	expect(
		await prisma.session.count({ where: { token: tokenOf(other) } })
	).toBe(1);
});
