import { createHmac } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { requireFreshUser } from '../../src/services/AuthService';
import { call } from '../helpers/app';

const credentials = { email: 'a@example.com', password: 'correct horse' };
let ip = 0;
// Sign-in is limited per address, so every call gets its own.
const next = () => `10.7.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`;

/// RFC 6238: HMAC-SHA1, 6 digits, 30 s, secret from the otpauth URI (base32).
function totp(uri: string, offsetSteps = 0): string {
	const base32 = new URL(uri).searchParams.get('secret')!;
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
	let bits = '';
	for (const c of base32.toUpperCase().replace(/=+$/, '')) {
		bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
	}
	const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(
		BigInt(Math.floor(Date.now() / 30_000) + offsetSteps)
	);
	const mac = createHmac('sha1', key).update(counter).digest();
	const o = mac[19] & 0xf;
	const code = (mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
	return String(code).padStart(6, '0');
}

/// `name=value` pairs of the Set-Cookie headers, merged into a cookie header.
function cookies(response: { headers: Record<string, unknown> }, old = '') {
	const jar = new Map(
		old
			.split('; ')
			.filter(Boolean)
			.map((c) => c.split(/=(.*)/s).slice(0, 2) as [string, string])
	);
	for (const line of [response.headers['set-cookie']].flat()) {
		if (!line) continue;
		const [pair] = (line as string).split(';');
		const [name, value] = pair.split(/=(.*)/s);
		if (value === '') jar.delete(name);
		else jar.set(name, value);
	}
	return [...jar].map(([n, v]) => `${n}=${v}`).join('; ');
}

const post = (path: string, payload: unknown, cookie = '', remote = next()) =>
	call('POST', `/api/auth/${path}`, {
		remoteAddress: remote,
		payload,
		headers: cookie ? { cookie } : undefined,
	});

/// Account with 2fa switched on; returns the otpauth URI and backup codes.
async function setup() {
	const signUp = await post('sign-up/email', { name: 'a', ...credentials });
	expect(signUp.statusCode).toBe(200);
	let cookie = cookies(signUp);
	const enabled = await post(
		'two-factor/enable',
		{ password: credentials.password },
		cookie
	);
	expect(enabled.statusCode).toBe(200);
	const { totpURI, backupCodes } = enabled.json<{
		totpURI: string;
		backupCodes: string[];
	}>();
	const verified = await post(
		'two-factor/verify-totp',
		{ code: totp(totpURI) },
		cookie
	);
	expect(verified.statusCode).toBe(200);
	cookie = cookies(verified, cookie);
	return {
		totpURI: totpURI,
		backupCodes: backupCodes,
		cookie,
	};
}

/// Password sign-in of the 2fa account: no session, only the challenge cookie.
async function signIn() {
	const response = await post('sign-in/email', credentials);
	return { response, cookie: cookies(response) };
}

beforeEach(async () => {
	await prisma.twoFactor.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
});

test('enable requires the login password and returns a totp uri and 10 backup codes', async () => {
	const signUp = await post('sign-up/email', { name: 'a', ...credentials });
	const cookie = cookies(signUp);

	const wrong = await post('two-factor/enable', { password: 'nope' }, cookie);
	expect(wrong.statusCode).toBe(400);
	expect(await prisma.twoFactor.count()).toBe(0);

	const enabled = await post(
		'two-factor/enable',
		{ password: credentials.password },
		cookie
	);
	expect(enabled.statusCode).toBe(200);
	const { totpURI, backupCodes } = enabled.json<{
		totpURI: string;
		backupCodes: string[];
	}>();
	expect(totpURI).toMatch(/^otpauth:\/\/totp\/WireVault:/);
	expect(new URL(totpURI).searchParams.get('issuer')).toBe('WireVault');
	expect(backupCodes).toHaveLength(10);
});

test('sign-in of an account with 2fa returns twoFactorRedirect and no session until verify-totp', async () => {
	const { totpURI } = await setup();
	await prisma.session.deleteMany();

	const { response, cookie } = await signIn();
	expect(response.json().twoFactorRedirect).toBe(true);
	expect(await prisma.session.count()).toBe(0);
	expect(cookie).not.toContain('session_token');

	const verified = await post(
		'two-factor/verify-totp',
		{ code: totp(totpURI) },
		cookie
	);
	expect(verified.statusCode).toBe(200);
	expect(await prisma.session.count()).toBe(1);
	expect(cookies(verified, cookie)).toContain('session_token');
});

test('a valid totp completes sign-in; a wrong one fails; the 6th try in a minute is rate limited', async () => {
	const { totpURI } = await setup();
	const { cookie } = await signIn();

	// Each try from another address: the limit is per account, not per IP.
	const wrong = totp(totpURI, 5);
	// `setup()` already spent the first of the five attempts.
	for (let i = 0; i < 4; i++) {
		const failed = await post(
			'two-factor/verify-totp',
			{ code: wrong },
			cookie
		);
		expect(failed.statusCode).toBe(401);
	}
	const limited = await post(
		'two-factor/verify-totp',
		{ code: totp(totpURI) },
		cookie
	);
	expect(limited.statusCode).toBe(429);
	expect(await prisma.session.count()).toBe(1);
});

test('a backup code works once and is then rejected', async () => {
	const { backupCodes } = await setup();
	await prisma.session.deleteMany();

	const first = await signIn();
	const ok = await post(
		'two-factor/verify-backup-code',
		{ code: backupCodes[0] },
		first.cookie
	);
	expect(ok.statusCode).toBe(200);

	const second = await signIn();
	const again = await post(
		'two-factor/verify-backup-code',
		{ code: backupCodes[0] },
		second.cookie
	);
	expect(again.statusCode).toBeGreaterThanOrEqual(400);
});

test('disable requires the login password', async () => {
	const { cookie } = await setup();

	const wrong = await post(
		'two-factor/disable',
		{ password: 'nope' },
		cookie
	);
	expect(wrong.statusCode).toBe(400);
	expect(await prisma.twoFactor.count()).toBe(1);

	const ok = await post(
		'two-factor/disable',
		{ password: credentials.password },
		cookie
	);
	expect(ok.statusCode).toBe(200);
	expect(await prisma.twoFactor.count()).toBe(0);
	expect((await signIn()).response.json().twoFactorRedirect).toBeUndefined();
});

test('fresh-session flow (A-RA) after re-login with 2fa yields a fresh session', async () => {
	const { totpURI } = await setup();
	// The session of the setup grows old.
	await prisma.session.updateMany({
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	const { cookie: challenge } = await signIn();

	const verified = await post(
		'two-factor/verify-totp',
		{ code: totp(totpURI) },
		challenge
	);
	expect(verified.statusCode).toBe(200);
	const jar = cookies(verified, challenge);
	await expect(
		requireFreshUser({ headers: { cookie: jar } } as never)
	).resolves.toEqual(expect.any(String));
});

test('trustDevice is rejected on both verify endpoints; the next sign-in still asks for the second step', async () => {
	const { totpURI, backupCodes } = await setup();
	await prisma.session.deleteMany();
	const { cookie } = await signIn();

	for (const [path, code] of [
		['two-factor/verify-totp', totp(totpURI)],
		['two-factor/verify-backup-code', backupCodes[0]],
	]) {
		const response = await post(path, { code, trustDevice: true }, cookie);
		expect(response.statusCode).toBe(400);
		expect(cookies(response, cookie)).not.toContain('trust_device');
	}
	expect(await prisma.session.count()).toBe(0);
	expect((await signIn()).response.json().twoFactorRedirect).toBe(true);
});
