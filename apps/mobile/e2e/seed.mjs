// Test accounts for the mobile E2E on the mobile dev server (port 8088,
// database wirevault_mobile; see README.md): signs up through the API and
// sets up the keys with core-wasm, as the web app does. Test values only.
// Usage (container): node apps/mobile/e2e/seed.mjs <email> [name]
import { readFileSync } from 'node:fs';
import process from 'node:process';
import {
	initSync,
	setupAccount,
} from '../../../packages/core-wasm/pkg/core.js';

const SERVER = process.env.SERVER ?? 'http://localhost:8088';
export const LOGIN_PASSWORD = 'Login-Pw!4f7Qz9Lm2Xv';
export const MASTER_PASSWORD = 'Master-Pw#8kT3rNw5Yb1';

initSync({
	module: readFileSync(
		new URL('../../../packages/core-wasm/pkg/core_bg.wasm', import.meta.url)
	),
});
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const wire = (w) => ({
	kdfSalt: b64(w.kdfSalt),
	kdfParams: w.kdfParams,
	envelope: w.envelope,
});

async function call(cookie, method, path, body) {
	const response = await fetch(`${SERVER}${path}`, {
		method,
		headers: {
			origin: SERVER,
			...(body ? { 'content-type': 'application/json' } : {}),
			...(cookie ? { cookie } : {}),
		},
		body: body ? JSON.stringify(body) : undefined,
	});
	if (!response.ok)
		throw new Error(
			`${method} ${path}: ${response.status} ${await response.text()}`
		);
	return response;
}

const email = process.argv[2] ?? 'mobile@example.com';
const signedUp = await call('', 'POST', '/api/auth/sign-up/email', {
	email,
	password: LOGIN_PASSWORD,
	name: process.argv[3] ?? 'Jona Beck',
});
const userId = (await signedUp.json()).user.id;
const cookie = signedUp.headers
	.getSetCookie()
	.map((c) => c.split(';')[0])
	.join('; ');
const keys = setupAccount(userId, 1, MASTER_PASSWORD);
await call(cookie, 'POST', '/api/v1/keys/me', {
	publicKey: b64(keys.publicKey),
	password: wire(keys.password),
	recovery: keys.recovery.map((c) => ({ ...wire(c.wrap), label: c.label })),
});
console.log(`seeded ${email} (${userId})`);
