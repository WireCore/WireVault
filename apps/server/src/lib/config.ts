import { BETTER_AUTH_SECRET, PUBLIC_URL, SMTP_FROM, SMTP_HOST } from 'globals';

/// Aborts the start without what sign-in and mail cannot work without: better
/// than failing on the first request or sending links that lead nowhere.
/// (`REGISTRATION` is checked when `globals.ts` loads.)
export function assertConfig(
	env: {
		publicUrl?: string;
		secret?: string;
		smtpHost?: string;
		smtpFrom?: string;
	} = {
		publicUrl: PUBLIC_URL,
		secret: BETTER_AUTH_SECRET,
		smtpHost: SMTP_HOST,
		smtpFrom: SMTP_FROM,
	}
) {
	if (!env.publicUrl) throw new Error('PUBLIC_URL is missing');
	if (!env.secret || env.secret.length < 32) {
		throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
	}
	if (env.smtpHost && !env.smtpFrom) {
		throw new Error('SMTP_FROM is missing (SMTP_HOST is set)');
	}
}
