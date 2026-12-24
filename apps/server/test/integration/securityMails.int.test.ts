import { beforeEach, expect, test, vi } from 'vitest';

// With SMTP, so that the mails go out (sendMail is mocked, as for the
// emergency mails).
vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import app from '../../src/index';
import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import {
	noteExport,
	noteProofFailure,
	noteSignIn,
} from '../../src/services/SecurityMailService';
import { call } from '../helpers/app';
import { type Who, account, api, resetDatabase } from '../helpers/org';

/// Phase 6, task 18: the security mails (new device, export, failed key
/// proofs), their hourly throttle, the switches and that a failing mail
/// never fails the action.

const mail = vi.mocked(sendMail);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Firefox/130.0';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36';
let alice: Who;

beforeEach(async () => {
	await resetDatabase();
	mail.mockReset();
	mail.mockResolvedValue(undefined);
	alice = await account('alice');
	// The sign-up and sign-in of `account` are known devices; start clean
	// with one known device.
	// The hooks of both sign-ins run detached: let them finish first.
	await vi.waitFor(async () =>
		expect(await prisma.seenDevice.count()).toBeGreaterThanOrEqual(2)
	);
	await new Promise((r) => setTimeout(r, 200));
	await prisma.seenDevice.deleteMany();
	await noteSignIn(alice.id, '203.0.113.5', FIREFOX);
	mail.mockClear();
});

const subjects = () => mail.mock.calls.map((c) => c[1]);

test('the first sign-in of an account sends nothing', async () => {
	await prisma.seenDevice.deleteMany();
	await noteSignIn(alice.id, '203.0.113.5', FIREFOX);
	expect(mail).not.toHaveBeenCalled();
});

test('a new user agent family and a new network send one mail', async () => {
	await noteSignIn(alice.id, '198.51.100.9', CHROME);
	expect(subjects()).toEqual(['New sign-in to your WireVault account']);
	const [to, , html] = mail.mock.calls[0];
	expect(to).toBe('alice@example.com');
	expect(html).toContain('Chrome, Windows');
	expect(html).toContain('198.51.100.0/24');
});

test('the mail follows the locale of the account', async () => {
	await prisma.user.update({
		where: { id: alice.id },
		data: { locale: 'de' },
	});
	await noteSignIn(alice.id, '198.51.100.9', CHROME);
	expect(subjects()).toEqual(['Neue Anmeldung in deinem WireVault-Konto']);
});

test('only one of the two being new is no new device', async () => {
	await noteSignIn(alice.id, '203.0.113.200', CHROME); // same /24
	await noteSignIn(alice.id, '192.0.2.1', FIREFOX); // same family
	await noteSignIn(alice.id, '203.0.113.5', FIREFOX); // browser update
	expect(mail).not.toHaveBeenCalled();
});

test('a device seen again is known; one unseen for 90 days is new', async () => {
	await noteSignIn(alice.id, '198.51.100.9', CHROME);
	await prisma.securityMailState.deleteMany(); // not the throttle
	mail.mockClear();
	await noteSignIn(alice.id, '198.51.100.10', CHROME);
	expect(mail).not.toHaveBeenCalled();
	// Everything seen is now 91 days old: it is pruned, and counts as new.
	await prisma.seenDevice.updateMany({
		data: { lastSeen: new Date(Date.now() - 91 * DAY) },
	});
	await noteSignIn(alice.id, '198.51.100.10', CHROME);
	expect(mail).toHaveBeenCalledTimes(1);
	// Only what was signed in with is kept; the other old rows are gone.
	expect(await prisma.seenDevice.count({ where: { userId: alice.id } })).toBe(
		2
	);
});

test('hashes only: no address or agent is stored', async () => {
	const rows = await prisma.seenDevice.findMany();
	expect(rows.length).toBe(2);
	expect(JSON.stringify(rows)).not.toMatch(/203\.0\.113|Firefox/);
});

test('switched off: no new-device mail, but the device is remembered', async () => {
	await prisma.user.update({
		where: { id: alice.id },
		data: { notifyNewDevice: false },
	});
	await noteSignIn(alice.id, '198.51.100.9', CHROME);
	expect(mail).not.toHaveBeenCalled();
	await prisma.user.update({
		where: { id: alice.id },
		data: { notifyNewDevice: true },
	});
	await noteSignIn(alice.id, '198.51.100.9', CHROME);
	expect(mail).not.toHaveBeenCalled();
});

test('the same mail goes out once an hour, across restarts', async () => {
	const now = new Date();
	await noteSignIn(alice.id, '198.51.100.9', CHROME, now);
	await noteSignIn(
		alice.id,
		'192.0.2.77',
		'Mozilla/5.0 (Macintosh) Safari/605',
		new Date(+now + 30 * 60_000)
	);
	expect(mail).toHaveBeenCalledTimes(1);
	await noteSignIn(
		alice.id,
		'192.0.2.77',
		'Mozilla/5.0 (Android 14) Chrome/120',
		new Date(+now + HOUR + 1000)
	);
	expect(mail).toHaveBeenCalledTimes(1); // 192.0.2.0/24 is known by now
	await noteSignIn(
		alice.id,
		'100.64.1.1',
		'Mozilla/5.0 (Android 14) Firefox/120',
		new Date(+now + HOUR + 2000)
	);
	expect(mail).toHaveBeenCalledTimes(2);
});

test('an export report mails once, without content', async () => {
	const first = await api('POST', '/api/v1/audit/export', alice);
	expect(first.statusCode).toBe(204);
	await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
	expect(subjects()).toEqual(['Your WireVault data was exported']);
	await api('POST', '/api/v1/audit/export', alice);
	await new Promise((r) => setTimeout(r, 200));
	expect(mail).toHaveBeenCalledTimes(1);
	expect(
		await prisma.auditEvent.count({ where: { action: 'user.export' } })
	).toBe(2);
});

test('an export report needs a session', async () => {
	const response = await call('POST', '/api/v1/audit/export', {});
	expect(response.statusCode).toBe(401);
});

test('switched off, an export is audited but not mailed', async () => {
	const put = await api('PUT', '/api/v1/account/security-mails', alice, {
		export: false,
	});
	expect(put.json()).toEqual({ newDevice: true, export: false });
	expect((await api('POST', '/api/v1/audit/export', alice)).statusCode).toBe(
		204
	);
	await noteExport(alice.id);
	expect(mail).not.toHaveBeenCalled();
	expect(
		await prisma.auditEvent.count({ where: { action: 'user.export' } })
	).toBe(1);
	const get = await api('GET', '/api/v1/account/security-mails', alice);
	expect(get.json()).toEqual({ newDevice: true, export: false });
});

test('switching a mail off needs a fresh sign-in, switching it on does not', async () => {
	await prisma.session.updateMany({
		where: { userId: alice.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	for (const body of [{ newDevice: false }, { export: false }]) {
		const put = await api(
			'PUT',
			'/api/v1/account/security-mails',
			alice,
			body
		);
		expect([put.statusCode, put.json().code]).toEqual([403, 'A-RA']);
	}
	const on = await api('PUT', '/api/v1/account/security-mails', alice, {
		newDevice: true,
		export: true,
	});
	expect(on.json()).toEqual({ newDevice: true, export: true });
});

const smtpError = () =>
	Object.assign(
		new Error('all recipients were rejected: alice@example.com'),
		{
			code: 'EENVELOPE',
			rejected: ['alice@example.com'],
		}
	);

test('a failing mail server does not fail the report and the log has no address', async () => {
	const log = vi.spyOn(app.log, 'error').mockImplementation(() => undefined);
	mail.mockRejectedValue(smtpError());
	const response = await api('POST', '/api/v1/audit/export', alice);
	expect(response.statusCode).toBe(204);
	await vi.waitFor(() => expect(log).toHaveBeenCalled());
	await expect(
		noteSignIn(alice.id, '198.51.100.9', CHROME)
	).resolves.toBeUndefined();
	const logged = JSON.stringify(log.mock.calls);
	expect(logged).toContain('EENVELOPE');
	expect(logged).not.toMatch(/alice|example\.com|198\.51/);
	log.mockRestore();
});

test('the key proof mail failing leaves the action alone and is retried on the next failure', async () => {
	const log = vi.spyOn(app.log, 'error').mockImplementation(() => undefined);
	mail.mockRejectedValue(smtpError());
	const fail = () =>
		api('POST', '/api/v1/keys/me/proof', alice, {
			id: 'nope',
			tag: Buffer.alloc(32).toString('base64'),
		});
	for (let i = 0; i < 5; i++) expect((await fail()).statusCode).toBe(403);
	await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
	await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1));
	expect(JSON.stringify(log.mock.calls)).not.toMatch(/alice|example\.com/);
	// The slot was given back: the next failure sends again.
	expect(await prisma.securityMailState.count()).toBe(0);
	mail.mockResolvedValue(undefined);
	expect((await fail()).statusCode).toBe(403);
	await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(2));
	log.mockRestore();
});

test('the export report is rate limited per route', async () => {
	const codes: number[] = [];
	for (let i = 0; i < 12; i++) {
		codes.push(
			(
				await call('POST', '/api/v1/audit/export', {
					remoteAddress: '192.0.2.99',
					headers: { cookie: alice.cookie },
				})
			).statusCode
		);
	}
	expect(codes.slice(0, 10)).toEqual(Array(10).fill(204));
	expect(codes.slice(10)).toEqual([429, 429]);
});

test('five failed key proofs in 15 minutes send one mail that cannot be switched off', async () => {
	await prisma.user.update({
		where: { id: alice.id },
		data: { notifyNewDevice: false, notifyExport: false },
	});
	for (let i = 0; i < 4; i++) {
		const response = await api('POST', '/api/v1/keys/me/proof', alice, {
			id: 'nope',
			tag: Buffer.alloc(32).toString('base64'),
		});
		expect(response.statusCode).toBe(403);
	}
	expect(mail).not.toHaveBeenCalled();
	await api('POST', '/api/v1/keys/me/proof', alice, {
		id: 'nope',
		tag: Buffer.alloc(32).toString('base64'),
	});
	await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
	expect(subjects()).toEqual([
		'Repeated failed unlock attempts on your WireVault account',
	]);
	// A sixth failure within the hour: the throttle holds.
	await noteProofFailure(alice.id);
	expect(mail).toHaveBeenCalledTimes(1);
});

test('failures older than 15 minutes do not count', async () => {
	const now = Date.now();
	for (let i = 0; i < 4; i++) {
		await noteProofFailure(alice.id, new Date(now - 16 * 60_000 + i));
	}
	await noteProofFailure(alice.id, new Date(now));
	expect(mail).not.toHaveBeenCalled();
	expect(await prisma.keyProofFailure.count()).toBe(1);
});

test('a real sign-in from a new device and network mails the owner', async () => {
	const response = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: '192.0.2.50',
		payload: { email: 'alice@example.com', password: 'correct horse' },
		headers: { 'user-agent': CHROME },
	});
	expect(response.statusCode).toBe(200);
	await vi.waitFor(() => expect(mail).toHaveBeenCalledTimes(1));
	expect(subjects()).toEqual(['New sign-in to your WireVault account']);
});
