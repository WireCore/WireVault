// The server for the desktop E2E: the built server (`apps/server/dist`) on
// the e2e database, like the web suites. The suite holds the database's suite
// lock for its whole run (see apps/web/e2e/suiteServer.ts), so no other
// suite resets the data under it while the server is stopped for the offline
// tests; then it empties the database once.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { connect } from '../../web/e2e/database.ts';
import {
	initSync,
	openItem,
	openItemKey,
	proveKeyPossession,
	sealItem,
	setupAccount,
	unwrapVaultKey,
} from '../../../packages/core-wasm/pkg/core.js';

export const SERVER = 'http://localhost:8080';
const ROOT = new URL('../../../', import.meta.url).pathname;
// The lock name of apps/web/e2e/suiteServer.ts.
const LOCK = 'wirevault_e2e_suite';
// apps/web/e2e/helpers.ts SERVER_ENV, test values only.
const ENV = {
	BETTER_AUTH_SECRET: 'e2e-test-secret-0123456789abcdef0123456789',
	WEB_ROOT: 'apps/web/dist',
	HIBP_MODE: 'offline',
	HIBP_DATA_DIR: 'apps/web/e2e/fixtures/hibp',
	RATE_LIMIT_MAX: '6000',
	LOG_LEVEL: 'warn',
	// The default /data/files does not exist in the desktop container.
	STORAGE_PATH: '/tmp/wirevault-e2e-files',
	PUBLIC_URL: SERVER,
	SERVER_PORT: '8080',
	// The account switch signs up a second account without an invitation.
	REGISTRATION: 'open',
};

let lock = null;
let server = null;

// Takes the suite lock (or fails at once) and empties the database.
export async function takeDatabase() {
	lock = await connect();
	const [{ got }] = await lock.query('SELECT GET_LOCK(?, 0) AS got', [LOCK]);
	if (got !== 1) {
		await lock.end();
		lock = null;
		throw new Error(
			`Another e2e suite is running on the e2e database (lock ${LOCK} is taken). Wait until it has finished.`
		);
	}
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: `${ROOT}apps/server`,
		stdio: 'pipe',
	});
}

export async function releaseDatabase() {
	await stopServer();
	await lock?.end();
}

const up = () =>
	fetch(`${SERVER}/health`).then(
		(r) => r.ok,
		() => false
	);

export async function startServer() {
	server = spawn('node', ['apps/server/dist/server.js'], {
		cwd: ROOT,
		env: { ...process.env, ...ENV },
		stdio: 'inherit',
	});
	for (let i = 0; i < 300 && !(await up()); i++) await sleep(200);
	if (!(await up())) throw new Error('the server did not start');
}

// Stops the server: the app is offline.
export async function stopServer() {
	if (!server) return;
	const exited = new Promise((done) => server.once('exit', done));
	server.kill();
	await exited;
	server = null;
}

/// Runs one statement on the e2e database.
export const sql = (statement, values) => lock.query(statement, values);

// ---- Accounts and items through the API, as another client of the account.

initSync({
	module: readFileSync(
		new URL('../../../packages/core-wasm/pkg/core_bg.wasm', import.meta.url)
	),
});
export const LOGIN_PASSWORD = 'Login-Pw!4f7Qz9Lm2Xv';
export const MASTER_PASSWORD = 'Master-Pw#8kT3rNw5Yb1';
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const fromB64 = (text) => new Uint8Array(Buffer.from(text, 'base64'));
const wire = (w) => ({
	kdfSalt: b64(w.kdfSalt),
	kdfParams: w.kdfParams,
	envelope: w.envelope,
});

// Sign-in and sign-up allow three requests per ten seconds and address.
let authTimes = [];
async function pace() {
	authTimes = authTimes.filter((t) => Date.now() - t < 10_500);
	if (authTimes.length >= 2)
		await sleep(10_500 - (Date.now() - authTimes[0]));
	authTimes.push(Date.now());
}

/// An account with keys and a fresh cookie session, as the web app makes it.
export async function createAccount(email) {
	const account = { email, cookie: '' };
	await pace();
	let r = await api(account, 'POST', '/api/auth/sign-up/email', {
		email,
		password: LOGIN_PASSWORD,
		name: email,
	});
	account.userId = (await r.json()).user.id;
	await signIn(account);
	account.keys = setupAccount(account.userId, 1, MASTER_PASSWORD);
	r = await api(account, 'POST', '/api/v1/keys/me', {
		publicKey: b64(account.keys.publicKey),
		password: wire(account.keys.password),
		recovery: account.keys.recovery.map((c) => ({
			...wire(c.wrap),
			label: c.label,
		})),
	});
	if (r.status !== 201 && r.status !== 200)
		throw new Error(`keys: ${r.status}`);
	return account;
}

export function api(account, method, path, body, ifMatch) {
	return fetch(`${SERVER}${path}`, {
		method,
		headers: {
			...(body !== undefined
				? { 'content-type': 'application/json' }
				: {}),
			origin: SERVER,
			...(account.cookie ? { cookie: account.cookie } : {}),
			...(ifMatch !== undefined ? { 'if-match': `"${ifMatch}"` } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

/// A fresh cookie session (the desktop code needs one) and the key proof.
export async function signIn(account) {
	await pace();
	account.cookie = '';
	const r = await api(account, 'POST', '/api/auth/sign-in/email', {
		email: account.email,
		password: LOGIN_PASSWORD,
	});
	if (!r.ok) throw new Error(`sign-in: ${r.status}`);
	account.cookie = r.headers
		.getSetCookie()
		.map((c) => c.split(';')[0])
		.join('; ');
}

async function prove(account) {
	let r = await api(account, 'POST', '/api/v1/keys/me/proof/challenge');
	const challenge = await r.json();
	const tag = proveKeyPossession(
		account.keys.keyHandle,
		fromB64(challenge.serverPublicKey),
		fromB64(challenge.nonce)
	);
	r = await api(account, 'POST', '/api/v1/keys/me/proof', {
		id: challenge.id,
		tag: b64(tag),
	});
	if (!r.ok) throw new Error(`proof: ${r.status}`);
}

/// The item titled `title`, opened with the account's own keys.
export async function readItem(account, title) {
	await prove(account);
	const sync = await (await api(account, 'GET', '/api/v1/sync')).json();
	for (const dto of sync.items.filter((i) => !i.purgedAt && !i.trashedAt)) {
		const v = sync.vaults.find((x) => x.id === dto.vaultId);
		const vk = unwrapVaultKey(
			account.keys.keyHandle,
			v.grant.envelope,
			v.id,
			v.keyVersion
		);
		const ik = openItemKey(
			vk,
			dto.itemKey,
			dto.vaultId,
			dto.vaultKeyVersion
		);
		const item = openItem(
			ik,
			dto.data,
			dto.id,
			dto.itemKeyVersion,
			dto.schemaVersion
		);
		if (item.title === title) return { dto, ik, item };
	}
	throw new Error(`no item ${title}`);
}

export const fieldValue = (item, id) =>
	item.sections.flatMap((s) => s.fields).find((f) => f.id === id)?.value;

/// Changes fields of an item as another client does: `values` by field id.
export async function changeItem(account, title, values) {
	const { dto, ik, item } = await readItem(account, title);
	for (const field of item.sections.flatMap((s) => s.fields))
		if (field.id in values) field.value = values[field.id];
	const r = await api(
		account,
		'PUT',
		`/api/v1/items/${dto.id}`,
		{
			data: sealItem(ik, dto.id, dto.itemKeyVersion, item),
			schemaVersion: dto.schemaVersion,
		},
		dto.revision
	);
	if (!r.ok) throw new Error(`change: ${r.status}`);
}

/// The code for the app's connect, as `/connect-desktop` asks for it.
export async function desktopCode(account, challenge) {
	const r = await api(account, 'POST', '/api/v1/desktop/codes', {
		challenge,
	});
	if (r.status !== 201) throw new Error(`desktop code: ${r.status}`);
	return (await r.json()).code;
}
