import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import { envProblems, secret } from './lib/env';

// Environment variables. Secrets go through `secret()` in `lib/env.ts`.

export const SERVER_HOST = process.env.SERVER_HOST || '0.0.0.0';
export const SERVER_PORT = Number(process.env.SERVER_PORT) || 80;
// `fatal`, `error`, `warn`, `info` (default; logs every request), `debug`,
// `trace` or `silent`.
export const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
// Who sits in front of the server and may set `X-Forwarded-For`: empty for
// nobody, `true` for everyone, a number for that many hops, otherwise a
// comma-separated list of addresses or networks. This decides which address
// the rate limit sees.
export const TRUST_PROXY = process.env.TRUST_PROXY;
// Requests per minute and address before the server answers with 429.
export const RATE_LIMIT_MAX = process.env.RATE_LIMIT_MAX;
// Leak check: `online` asks api.pwnedpasswords.com (with cache), `offline`
// reads the range files from `HIBP_DATA_DIR`, `off` switches the check off.
const HIBP_MODES = ['online', 'offline', 'off'] as const;
const hibpMode = process.env.HIBP_MODE || 'online';
// A typo must not silently fall back to `online`: the prefix would leave.
// Reported at start by `assertConfig`.
if (!(HIBP_MODES as readonly string[]).includes(hibpMode)) {
	envProblems.push(
		`HIBP_MODE must be one of ${HIBP_MODES.join(', ')}, got "${hibpMode}"`
	);
}
export const HIBP_MODE = hibpMode as (typeof HIBP_MODES)[number];
// Upper bound for the online cache: the sum of the cached body lengths.
export const HIBP_CACHE_MAX_BYTES =
	Number(process.env.HIBP_CACHE_MAX_BYTES) || 50 * 1024 * 1024;
export const HIBP_DATA_DIR = process.env.HIBP_DATA_DIR || '/data/hibp';
// 2FA hints: `online` loads the public list from api.2fa.directory once a
// day, `off` never connects (air-gapped instances) and serves an empty list.
const TFA_MODES = ['online', 'off'] as const;
const tfaMode = process.env.TWOFACTOR_DIRECTORY || 'online';
if (!(TFA_MODES as readonly string[]).includes(tfaMode)) {
	envProblems.push(
		`TWOFACTOR_DIRECTORY must be one of ${TFA_MODES.join(', ')}, got "${tfaMode}"`
	);
}
export const TWOFACTOR_DIRECTORY = tfaMode as (typeof TFA_MODES)[number];
// SIEM webhooks post to public `https` addresses only; `1` also allows
// private and loopback targets (a SIEM inside your own network), never
// link-local or 0.0.0.0/8. Read on every check.
export const webhookAllowPrivate = () =>
	process.env.WEBHOOK_ALLOW_PRIVATE === '1';
// Directory of the built web app (`apps/web/dist`). Empty: the server serves
// no web app.
export const WEB_ROOT = process.env.WEB_ROOT || '';
// MariaDB connection, e.g. `mysql://user:password@host:3306/database`. Read
// through `secret()` (`DATABASE_URL_FILE` works too).
export const DATABASE_URL = secret('DATABASE_URL');
// `true` makes the connection TLS-only and checks the certificate;
// `DATABASE_SSL_CA` is the path to the CA file to trust.
export const DATABASE_SSL = process.env.DATABASE_SSL === 'true';
export const DATABASE_SSL_CA = process.env.DATABASE_SSL_CA;
export const DATABASE_CONNECTION_LIMIT =
	Number(process.env.DATABASE_CONNECTION_LIMIT) || 5;
// Public address of the instance, e.g. `https://vault.example.com`: the base
// of invite links and of the sign-in cookie. Checked at start (lib/config.ts).
export const PUBLIC_URL = process.env.PUBLIC_URL;
// Signs the sessions; at least 32 characters (checked at start).
export const BETTER_AUTH_SECRET = secret('BETTER_AUTH_SECRET');
// Who may register after the first account: `invite` needs an invitation,
// `open` lets anyone in.
const REGISTRATION_MODES = ['invite', 'open'] as const;
const registration = process.env.REGISTRATION || 'invite';
// A typo must not silently fall back to `open` or `invite`.
if (!(REGISTRATION_MODES as readonly string[]).includes(registration)) {
	envProblems.push(
		`REGISTRATION must be one of ${REGISTRATION_MODES.join(', ')}, got "${registration}"`
	);
}
export const REGISTRATION = registration as (typeof REGISTRATION_MODES)[number];
// How long an invitation stays valid.
export const INVITE_TTL_HOURS = Number(process.env.INVITE_TTL_HOURS) || 168;
// `1` adds the test-only routes (E2E: `POST /api/v1/test/emergency/:id/elapse`).
// Never set in production images.
export const TEST_ROUTES = process.env.WIREVAULT_TEST_ROUTES === '1';
// Mail is optional: without `SMTP_HOST` nothing is sent, and invitations come
// back as a link in the API response.
export const SMTP_HOST = process.env.SMTP_HOST;
export const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
export const SMTP_SECURE = process.env.SMTP_SECURE === 'true';
export const SMTP_USER = process.env.SMTP_USER;
export const SMTP_PASSWORD = secret('SMTP_PASSWORD');
// Sender address; required when `SMTP_HOST` is set (checked at start).
export const SMTP_FROM = process.env.SMTP_FROM;
// `local` (default): accounts, sign-in and organisations live here.
// `wirecloud`: sign-in through WireCloud (OIDC), organisations, members and
// teams come from there.
const AUTH_MODES = ['local', 'wirecloud'] as const;
const authMode = process.env.AUTH_MODE || 'local';
if (!(AUTH_MODES as readonly string[]).includes(authMode)) {
	envProblems.push(
		`AUTH_MODE must be one of ${AUTH_MODES.join(', ')}, got "${authMode}"`
	);
}
export const AUTH_MODE = authMode as (typeof AUTH_MODES)[number];
export const isWireCloud = () => AUTH_MODE === 'wirecloud';
// `wirecloud` mode: a sign-in counts for 12 hours (like the CAC), then
// WireCloud is asked again, so that a withdrawal does not linger. On /api/v1
// (`AuthService`) and /api/auth (`lib/auth.ts`).
export const pastWireCloudCap = (session: { createdAt: Date | string }) =>
	Date.now() - new Date(session.createdAt).getTime() > 12 * 60 * 60 * 1000;
// The WireCloud settings, all URLs without a trailing slash. Only used in
// `wirecloud` mode.
const url = (value: string | undefined) =>
	value?.replace(/\/+$/, '') || undefined;
// Where WireCloud is, as browsers reach it.
export const WIRECLOUD_URL = url(process.env.WIRECLOUD_URL);
// Where WireCloud's app is, which the web app links to; the API's address if
// the app has no address of its own.
export const WIRECLOUD_APP_URL =
	url(process.env.WIRECLOUD_APP_URL) ?? WIRECLOUD_URL;
// The issuer of the admin tokens, and where the keys come from. Only differs
// from WIRECLOUD_URL in development, where the server reaches WireCloud under
// another name.
export const WIRECLOUD_ISSUER =
	url(process.env.WIRECLOUD_ISSUER) ?? WIRECLOUD_URL;
export const WIRECLOUD_JWKS_URL =
	url(process.env.WIRECLOUD_JWKS_URL) ??
	(WIRECLOUD_ISSUER && `${WIRECLOUD_ISSUER}/.well-known/jwks.json`);
// This instance's identifier in WireCloud (`aud`).
export const WIRECLOUD_AUDIENCE =
	url(process.env.WIRECLOUD_AUDIENCE) ?? url(PUBLIC_URL);
// The OIDC sign-in at WireCloud.
export const WIRECLOUD_OIDC_ISSUER =
	url(process.env.WIRECLOUD_OIDC_ISSUER) ??
	(WIRECLOUD_URL && `${WIRECLOUD_URL}/api/auth`);
export const WIRECLOUD_OIDC_CLIENT_ID =
	process.env.WIRECLOUD_OIDC_CLIENT_ID || undefined;
export const WIRECLOUD_OIDC_CLIENT_SECRET = secret(
	'WIRECLOUD_OIDC_CLIENT_SECRET'
);
if (isWireCloud()) {
	for (const [name, value] of [
		['WIRECLOUD_URL', WIRECLOUD_URL],
		['WIRECLOUD_OIDC_CLIENT_ID', WIRECLOUD_OIDC_CLIENT_ID],
		['WIRECLOUD_OIDC_CLIENT_SECRET', WIRECLOUD_OIDC_CLIENT_SECRET],
	]) {
		if (!value)
			envProblems.push(`${name} is missing (AUTH_MODE=wirecloud)`);
	}
}
// File store for Send files and attachments (ciphertext only, named by a
// random UUID): `fs` (default) writes below `STORAGE_PATH`, `s3` into an S3
// bucket (`S3_*`). The fs path is checked for writing at start.
const STORAGE_DRIVERS = ['fs', 's3'] as const;
const storageDriver = process.env.STORAGE_DRIVER || 'fs';
if (!(STORAGE_DRIVERS as readonly string[]).includes(storageDriver)) {
	envProblems.push(
		`STORAGE_DRIVER must be one of ${STORAGE_DRIVERS.join(', ')}, got "${storageDriver}"`
	);
}
export const STORAGE_DRIVER = storageDriver as (typeof STORAGE_DRIVERS)[number];
export const STORAGE_PATH = process.env.STORAGE_PATH || '/data/files';
// Empty endpoint: AWS itself. MinIO and most other S3 services need
// `S3_FORCE_PATH_STYLE=true`. Without both keys the AWS SDK's own credential
// chain applies (IAM role, ~/.aws).
export const S3_ENDPOINT = process.env.S3_ENDPOINT || undefined;
export const S3_REGION = process.env.S3_REGION || 'us-east-1';
export const S3_BUCKET = process.env.S3_BUCKET || undefined;
export const S3_FORCE_PATH_STYLE = process.env.S3_FORCE_PATH_STYLE === 'true';
export const S3_ACCESS_KEY_ID = secret('S3_ACCESS_KEY_ID');
export const S3_SECRET_ACCESS_KEY = secret('S3_SECRET_ACCESS_KEY');
if (STORAGE_DRIVER === 's3') {
	if (!S3_BUCKET)
		envProblems.push('S3_BUCKET is missing (STORAGE_DRIVER=s3)');
	if (!S3_ACCESS_KEY_ID !== !S3_SECRET_ACCESS_KEY) {
		envProblems.push(
			'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together'
		);
	}
}
