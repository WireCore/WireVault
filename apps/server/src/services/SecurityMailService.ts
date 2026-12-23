import { createHash } from 'node:crypto';
import { normalizeIP } from '@fastify/rate-limit';
import app from 'index';
import prisma from 'database';
import { PUBLIC_URL, SMTP_HOST } from 'globals';
import { toLocale } from 'lib/locale';
import { sendTemplatedMail, type SecurityMailKind } from 'lib/mails';

/// Security mails to the account owner: a sign-in from a new device, a
/// reported export, repeated failed key proofs. They never carry item data,
/// and a failing mail (or none configured) never fails the action that
/// triggered them: errors are logged without user data.

const HOUR = 3_600_000;
export const DEVICE_DAYS = 90;
export const PROOF_WINDOW_MS = 15 * 60_000;
export const PROOF_MAX = 5;

const BROWSERS: [RegExp, string][] = [
	[/Edg\//, 'Edge'],
	[/OPR\/|Opera/, 'Opera'],
	[/Firefox\//, 'Firefox'],
	[/Chrome\/|Chromium\//, 'Chrome'],
	[/Safari\//, 'Safari'],
];
const SYSTEMS: [RegExp, string][] = [
	[/Windows/i, 'Windows'],
	[/Android/, 'Android'],
	[/iPhone|iPad|iOS/, 'iOS'],
	[/Mac OS X|Macintosh|macos/i, 'macOS'],
	[/CrOS/, 'ChromeOS'],
	[/Linux/i, 'Linux'],
];
const CLIENTS = /^WireVault (extension|desktop|CLI|mobile)/;

/// The device family of a user agent: client app (if any), browser and
/// operating system, without versions, so that a browser update is no new
/// device. An unknown agent is the empty string. First match wins (coarse).
export function uaFamily(ua: string | null | undefined): string {
	if (!ua) return '';
	const pick = (list: [RegExp, string][]) =>
		list.find(([re]) => re.test(ua))?.[1];
	const client = CLIENTS.exec(ua)?.[0];
	return [client, pick(BROWSERS), pick(SYSTEMS)].filter(Boolean).join(', ');
}

/// The network of an address: IPv4 by its /24, IPv6 by its /64 (the
/// normalisation of the rate limit; /64 is one subscriber's LAN and where
/// privacy extensions rotate), a mapped IPv4 as IPv4. Shown as such in the
/// mail, no more precise than that.
export function ipFamily(ip: string | null | undefined): string {
	if (!ip) return '';
	const address = normalizeIP(ip);
	if (address.includes(':')) return `${address}/64`;
	const [a, b, c] = address.split('.');
	return c === undefined ? '' : `${a}.${b}.${c}.0/24`;
}

const fingerprint = (userId: string, kind: string, value: string) =>
	createHash('sha256').update(`${userId}|${kind}|${value}`).digest('hex');

type Sender = { email: string; locale: string; serviceOrgId: string | null };

/// Claims the hourly slot of `kind` for the account, once across processes
/// and restarts: only the caller whose update or insert wins sends.
async function claim(userId: string, kind: SecurityMailKind, now: Date) {
	const { count } = await prisma.securityMailState.updateMany({
		where: { userId, kind, lastSentAt: { lt: new Date(+now - HOUR) } },
		data: { lastSentAt: now },
	});
	if (count) return true;
	try {
		await prisma.securityMailState.create({
			data: { userId, kind, lastSentAt: now },
		});
		return true;
	} catch (error) {
		// The row exists and is younger than an hour; anything else is real.
		if ((error as { code?: string }).code === 'P2002') return false;
		throw error;
	}
}

const stamp = (at: Date) =>
	at.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

async function send(
	user: Sender & { id: string },
	kind: SecurityMailKind,
	data: Record<string, unknown>,
	now: Date
) {
	if (!SMTP_HOST || user.serviceOrgId) return;
	if (!(await claim(user.id, kind, now))) return;
	try {
		await sendTemplatedMail(
			kind,
			user.email,
			toLocale(user.locale) ?? 'en',
			{
				time: stamp(now),
				link: PUBLIC_URL
					? `${PUBLIC_URL.replace(/\/$/, '')}/settings`
					: '',
				...data,
			}
		);
	} catch (error) {
		// Give the slot back, so that the next trigger retries.
		await prisma.securityMailState
			.deleteMany({ where: { userId: user.id, kind } })
			.catch(() => undefined);
		throw error;
	}
}

/// Logs the kind and a non-identifying error code only: a mail error can
/// carry the recipient's address.
const failed = (kind: SecurityMailKind, error: unknown) => {
	const code = (error as { code?: unknown } | null)?.code;
	app.log.error(
		{ kind, code: typeof code === 'string' ? code : 'unknown' },
		'Security mail not sent'
	);
};

const userOf = (userId: string) =>
	prisma.user.findUnique({
		where: { id: userId },
		select: {
			id: true,
			email: true,
			locale: true,
			serviceOrgId: true,
			notifyNewDevice: true,
			notifyExport: true,
		},
	});

/// A session was opened. Remembers its device family and network (hashed,
/// 90 days from the last sign-in with it) and mails the owner when both are
/// new. The first sign-in of an account has nothing to compare with: no mail.
export async function noteSignIn(
	userId: string,
	ip: string | null | undefined,
	userAgent: string | null | undefined,
	now = new Date()
) {
	try {
		const user = await userOf(userId);
		if (!user || user.serviceOrgId) return;
		const device = uaFamily(userAgent);
		const network = ipFamily(ip);
		const cutoff = new Date(+now - DEVICE_DAYS * 86_400_000);
		const all = await prisma.seenDevice.findMany({ where: { userId } });
		const seen = all.filter((s) => s.lastSeen >= cutoff);
		await prisma.seenDevice.deleteMany({
			where: { userId, lastSeen: { lt: cutoff } },
		});
		const keys = [
			{ kind: 'ua', hash: fingerprint(userId, 'ua', device) },
			{ kind: 'net', hash: fingerprint(userId, 'net', network) },
		];
		for (const { kind, hash } of keys) {
			await prisma.seenDevice.upsert({
				where: { userId_kind_hash: { userId, kind, hash } },
				create: { userId, kind, hash, lastSeen: now },
				update: { lastSeen: now },
			});
		}
		const known = keys.some((k) =>
			seen.some((s) => s.kind === k.kind && s.hash === k.hash)
		);
		// `all`, not `seen`: an account back after 90 days is no first sign-in.
		if (!all.length || known || !user.notifyNewDevice) return;
		await send(user, 'security-new-device', { device, network }, now);
	} catch (error) {
		failed('security-new-device', error);
	}
}

/// The client reports an export (no content).
export async function noteExport(userId: string, now = new Date()) {
	try {
		const user = await userOf(userId);
		if (!user?.notifyExport) return;
		await send(user, 'security-export', {}, now);
	} catch (error) {
		failed('security-export', error);
	}
}

/// A key proof of the account failed: the fifth within 15 minutes mails the
/// owner, whatever the switches say.
export async function noteProofFailure(userId: string, now = new Date()) {
	try {
		const from = new Date(+now - PROOF_WINDOW_MS);
		await prisma.keyProofFailure.deleteMany({
			where: { userId, at: { lt: from } },
		});
		await prisma.keyProofFailure.create({ data: { userId, at: now } });
		const count = await prisma.keyProofFailure.count({ where: { userId } });
		if (count < PROOF_MAX) return;
		const user = await userOf(userId);
		if (user) await send(user, 'security-key-proof', { count }, now);
	} catch (error) {
		failed('security-key-proof', error);
	}
}

export const getSettings = async (userId: string) => {
	const u = await prisma.user.findUniqueOrThrow({
		where: { id: userId },
		select: { notifyNewDevice: true, notifyExport: true },
	});
	return { newDevice: u.notifyNewDevice, export: u.notifyExport };
};

export async function setSettings(
	userId: string,
	s: { newDevice?: boolean; export?: boolean }
) {
	await prisma.user.update({
		where: { id: userId },
		data: { notifyNewDevice: s.newDevice, notifyExport: s.export },
	});
	return getSettings(userId);
}
