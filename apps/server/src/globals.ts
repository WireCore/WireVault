import dotenv from 'dotenv';
dotenv.config({ quiet: true });
import { secret } from './lib/env';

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
if (!(HIBP_MODES as readonly string[]).includes(hibpMode)) {
	throw new Error(
		`HIBP_MODE must be one of ${HIBP_MODES.join(', ')}, got "${hibpMode}"`
	);
}
export const HIBP_MODE = hibpMode as (typeof HIBP_MODES)[number];
export const HIBP_DATA_DIR = process.env.HIBP_DATA_DIR || '/data/hibp';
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
