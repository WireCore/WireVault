import { readFileSync } from 'node:fs';
import {
	BETTER_AUTH_SECRET,
	DATABASE_URL,
	HIBP_MODE,
	PUBLIC_URL,
	REGISTRATION,
	SMTP_FROM,
	SMTP_HOST,
	TRUST_PROXY,
} from 'globals';
import { envProblems } from './env';

/// One line per problem, no stack: `server.ts` prints `message` as is.
export class ConfigError extends Error {}

// `https://`, or plain http for exactly localhost and 127.0.0.1 (tests): the
// web crypto and passkeys need a secure context.
function publicUrlProblem(value: string): string | undefined {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return 'PUBLIC_URL is not a valid URL';
	}
	const local = ['localhost', '127.0.0.1'].includes(url.hostname);
	if (url.protocol === 'https:' || (url.protocol === 'http:' && local))
		return;
	return 'PUBLIC_URL must start with https:// (http:// only for localhost and 127.0.0.1)';
}

/// Aborts the start without what sign-in and mail cannot work without: better
/// than failing on the first request or sending links that lead nowhere. All
/// problems are collected and thrown together as one `ConfigError`, one line
/// each. Values never appear in the messages.
export function assertConfig(
	env: {
		databaseUrl?: string;
		publicUrl?: string;
		secret?: string;
		smtpHost?: string;
		smtpFrom?: string;
		problems?: string[];
	} = {
		databaseUrl: DATABASE_URL,
		publicUrl: PUBLIC_URL,
		secret: BETTER_AUTH_SECRET,
		smtpHost: SMTP_HOST,
		smtpFrom: SMTP_FROM,
		problems: envProblems,
	}
) {
	const problems = [...(env.problems ?? [])];
	if (!env.databaseUrl) problems.push('DATABASE_URL is missing');
	if (!env.publicUrl) problems.push('PUBLIC_URL is missing');
	else {
		const problem = publicUrlProblem(env.publicUrl);
		if (problem) problems.push(problem);
	}
	if (!env.secret) problems.push('BETTER_AUTH_SECRET is missing');
	else if (env.secret.length < 32) {
		problems.push('BETTER_AUTH_SECRET must be at least 32 characters');
	}
	if (env.smtpHost && !env.smtpFrom) {
		problems.push('SMTP_FROM is missing (SMTP_HOST is set)');
	}
	if (problems.length) throw new ConfigError(problems.join('\n'));
}

// WIREVAULT_VERSION is set in the production image. Otherwise package.json,
// found relative to this file: src/lib and dist/lib both sit two levels
// below apps/server, so tsx, vitest and the build all resolve it.
function version(): string {
	if (process.env.WIREVAULT_VERSION) return process.env.WIREVAULT_VERSION;
	try {
		const url = new URL('../../package.json', import.meta.url);
		// eslint-disable-next-line security/detect-non-literal-fs-filename
		return (JSON.parse(readFileSync(url, 'utf8')) as { version: string })
			.version;
	} catch {
		return 'unknown';
	}
}

/// The line logged at start: version and modes, no secrets.
export function startupLine(
	env: { smtpHost?: string; trustProxy?: string } = {
		smtpHost: SMTP_HOST,
		trustProxy: TRUST_PROXY,
	}
): string {
	return `WireVault ${version()} starting: REGISTRATION=${REGISTRATION} HIBP_MODE=${HIBP_MODE} SMTP=${env.smtpHost ? 'on' : 'off'} TRUST_PROXY=${env.trustProxy || 'off'}`;
}
