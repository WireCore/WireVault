// Items of every type for the mobile E2E (Task 7), written as the web app
// writes them: the client's stores in Node with core-wasm in process, signed
// in with the seed account's cookie. Test values only.
// Usage (container, through tsx for the client's TypeScript):
//   npx tsx apps/mobile/e2e/items.mjs [email]        the typed items
//   npx tsx apps/mobile/e2e/items.mjs [email] bulk N  N more logins (list speed)
//   … [email] extras   a custom type and a note with two attachments (Task 8)
//   … [email] change TITLE FIELD VALUE   a change made elsewhere (conflict)
//   … [email] org OTHER [NAME]   an org with OTHER, the logins "Teilen-Test" and
//                         "Org-Teilen-Test" shared with nobody; prints OTHER's
//                         key fingerprints (Task 9)
//   … [email] reader OTHER   a vault which OTHER may only read, with a folder and
//                         the login "Nur-Lesen-Test" (after `org OTHER Lese-Org`)
//   … [email] autofill   the login "Autofill-Test" for localhost:8088 (Task 10),
//                         without passkeys; no login "localhost" (Task 11)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { createPinia, setActivePinia } from 'pinia';
import { createClient } from '../../../packages/client/src/index.ts';
import { cryptoApi } from '../../../packages/client/src/crypto/cryptoApi.ts';
import { createInProcessBackend } from '../../../packages/client/src/crypto/inProcess.ts';
import * as orgApi from '../../../packages/client/src/lib/orgApi.ts';
import * as api from '../../../packages/client/src/lib/vaultApi.ts';
import { uuidv7 } from '../../../packages/client/src/lib/uuid.ts';
import { useDataStore } from '../../../packages/client/src/stores/data.ts';
import { useItemsStore } from '../../../packages/client/src/stores/items.ts';
import { useOrgsStore } from '../../../packages/client/src/stores/orgs.ts';
import { useSessionStore } from '../../../packages/client/src/stores/session.ts';
import { useVaultStore } from '../../../packages/client/src/stores/vault.ts';

const SERVER = process.env.SERVER ?? 'http://localhost:8088';
// The seed accounts' passwords (seed.mjs, which runs when imported).
const LOGIN_PASSWORD = 'Login-Pw!4f7Qz9Lm2Xv';
const MASTER_PASSWORD = 'Master-Pw#8kT3rNw5Yb1';
const [email = 'mobile@example.com', mode, count = '10000'] =
	process.argv.slice(2);
const root = new URL('../../../', import.meta.url);
const fixture = (path) =>
	readFileSync(new URL(`crates/core/tests/fixtures/${path}`, root), 'utf8');

// The leaked one has a range file in apps/web/e2e/fixtures/hibp (offline
// HIBP of the dev server).
const LEAKED = 'Xk9#mQ2$vL7wRt4Zb';
const REUSED = 'Hafen-Lotse!2026';

const memory = new Map();
globalThis.localStorage = {
	getItem: (k) => memory.get(k) ?? null,
	setItem: (k, v) => memory.set(k, String(v)),
	removeItem: (k) => memory.delete(k),
};

const signIn = await fetch(`${SERVER}/api/auth/sign-in/email`, {
	method: 'POST',
	headers: { origin: SERVER, 'content-type': 'application/json' },
	body: JSON.stringify({ email, password: LOGIN_PASSWORD }),
});
if (!signIn.ok) throw new Error(`sign-in: ${signIn.status}`);
const cookie = signIn.headers
	.getSetCookie()
	.map((c) => c.split(';')[0])
	.join('; ');
const userId = (await signIn.json()).user.id;
// better-auth's routes as its client calls them (organizations).
const auth = async (path, body) => {
	const reply = await fetch(`${SERVER}/api/auth${path}`, {
		method: 'POST',
		headers: {
			cookie,
			origin: SERVER,
			'content-type': 'application/json',
		},
		body: JSON.stringify(body),
	});
	const data = await reply.json().catch(() => null);
	return reply.ok
		? { data, error: null }
		: { data: null, error: { ...data, status: reply.status } };
};

const kv = new Map();
setActivePinia(createPinia());
createClient({
	baseUrl: SERVER,
	auth: { kind: 'cookie' },
	fetch: (url, init = {}) =>
		fetch(url, {
			...init,
			headers: { ...init.headers, cookie, origin: SERVER },
		}),
	onUnauthenticated: () => {
		throw new Error('401');
	},
	authClient: {
		organization: { create: (body) => auth('/organization/create', body) },
	},
	// The web app's names (the private vault is made here if missing).
	translate: (key) => ({ 'vault.defaultName': 'Privat' })[key] ?? key,
	createCryptoBackend: () =>
		createInProcessBackend(
			readFileSync(new URL('packages/core-wasm/pkg/core_bg.wasm', root))
		),
	autoLock: false,
	keyValueStore: {
		get: async (k) => kv.get(k),
		set: async (k, v) => void kv.set(k, v),
		delete: async (k) => void kv.delete(k),
		keys: async (prefix) =>
			[...kv.keys()].filter((k) => k.startsWith(prefix)),
	},
	appState: { onActivity: () => () => {}, onState: () => () => {} },
});
useSessionStore().user = { id: userId, email };
await useVaultStore().unlock(MASTER_PASSWORD);
const items = useItemsStore();
await items.load();

async function vaultNamed(name) {
	if (!items.vaults.some((v) => v.name === name)) {
		await items.createVault(name);
		await items.load();
	}
	return items.vaults.find((v) => v.name === name).id;
}

/// A folder of vault `vault` (the private one), in folder `parentId`.
async function folderNamed(
	name,
	parentId = null,
	vault = items.vaults.find((v) => !v.orgId)
) {
	const found = vault.folders.find(
		(f) => f.name === name && f.parentId === parentId
	);
	if (found) return found.id;
	const id = uuidv7();
	await items.changeFolders(vault.id, (list) => [
		...list,
		{ id, parentId, name },
	]);
	return id;
}

/// An own collection, in collection `parentId`.
async function collectionNamed(name, parentId = null) {
	const data = useDataStore();
	const scope = { kind: 'user' };
	const found = data
		.collectionNodes(scope)
		.find((c) => c.name === name && c.parentId === parentId);
	return found?.id ?? data.saveCollection(scope, null, name, parentId);
}

if (mode === 'bulk') {
	// Sealed and sent in batches of 100, as the web app's import does.
	const vaultId = await vaultNamed('Masse');
	const ctx = items.transferContext();
	const vk = ctx.vaultKeys.get(vaultId);
	let batch = [];
	for (let i = 0; i < Number(count); i++) {
		const id = uuidv7();
		const key = await cryptoApi.newSymmetricKey();
		const draft = await items.create('login', vaultId);
		draft.item.title = `Konto ${String(i).padStart(5, '0')}`;
		draft.item.sections[0].fields.find((f) => f.id === 'username').value =
			`nutzer${i}@example.com`;
		batch.push({
			id,
			itemKey: await cryptoApi.sealItemKey(
				vk.handle,
				key,
				vaultId,
				vk.version
			),
			itemKeyVersion: 1,
			vaultKeyVersion: vk.version,
			schemaVersion: 1,
			data: await cryptoApi.sealItem(key, id, 1, draft.item),
		});
		void cryptoApi.releaseKey(key);
		if (batch.length === 100 || i === Number(count) - 1) {
			await useVaultStore().withProof(() =>
				api.importItems(vaultId, batch)
			);
			batch = [];
		}
	}
	console.log(`seeded ${count} logins for ${email}`);
	process.exit(0);
}

if (mode === 'change') {
	const [title, fieldId, value] = process.argv.slice(4);
	const found = [...items.items.values()].find(
		(e) => e.item.title === title && !e.deletedAt
	);
	if (!found) throw new Error(`no item ${title}`);
	const item = JSON.parse(JSON.stringify(found.item));
	item.sections.flatMap((s) => s.fields).find((f) => f.id === fieldId).value =
		value;
	await items.save({ ...found, item }, found.item);
	console.log(`changed ${fieldId} of ${title}`);
	process.exit(0);
}

if (mode === 'join') {
	// OTHER's side of `org`: accepts the invitation (`-`: none, already a
	// member), then loads and creates its membership key, as the web app's
	// invitation page does (its load starts that without waiting).
	if (process.argv[4] !== '-')
		await useVaultStore().withProof(async () => {
			const accepted = await auth('/organization/accept-invitation', {
				invitationId: process.argv[4],
			});
			if (accepted.error)
				throw Object.assign(
					new Error(accepted.error.code),
					accepted.error
				);
		});
	await items.load();
	await useOrgsStore().afterSync();
	console.log(`${email} joined`);
	process.exit(0);
}

if (mode === 'org') {
	// Item sharing (Task 9): this account and OTHER share an org, so each is
	// among the other's people and a member with a membership key; the login
	// "Teilen-Test" (private vault) and "Org-Teilen-Test" (an org vault)
	// start shared with nobody. Prints OTHER's account key fingerprint
	// (FINGERPRINT) and membership key fingerprint (MEMBER_FINGERPRINT).
	const other = process.argv[4] ?? 'mobile2@example.com';
	const ORG = process.argv[5] ?? 'Mobil-Org';
	const orgs = useOrgsStore();
	let orgId = orgs.orgs.find((o) => o.name === ORG)?.id;
	if (!orgId) orgId = await orgs.createOrg(ORG);
	// The org's keys and the all-members team key (the load only starts it).
	await orgs.afterSync();
	const proven = (action) => useVaultStore().withProof(action);
	const people = () => proven(() => api.people());
	const member = async () =>
		(await proven(() => orgApi.listMembers(orgId))).find(
			(m) => m.email === other
		);
	let invitation = '-';
	if (!(await member())) {
		// An invitation of an earlier, cut run still stands.
		const open = (await proven(() => orgApi.listInvitations(orgId))).find(
			(i) => i.email === other && i.status === 'pending'
		);
		const invited =
			open ??
			(await auth('/organization/invite-member', {
				email: other,
				role: 'member',
				organizationId: orgId,
			}));
		if (invited.error)
			throw new Error(`invite: ${JSON.stringify(invited.error)}`);
		invitation = open?.id ?? invited.data.id;
	}
	// Accepting and the membership key need OTHER's own unlocked session.
	if (invitation !== '-' || !(await member())?.key)
		execFileSync(
			'npx',
			['tsx', fileURLToPath(import.meta.url), other, 'join', invitation],
			{ stdio: 'inherit' }
		);
	const person = (await people()).find((p) => p.email === other);
	const memberKey = (await member())?.key;
	if (!person?.key || !memberKey) throw new Error(`${other} has no keys`);
	await items.load();
	await orgs.afterSync();
	const vaultOf = async (name, org) => {
		const found = () =>
			items.vaults.find(
				(v) => v.name === name && (v.orgId ?? null) === org
			);
		if (!found()) {
			await items.createVault(name, org ?? undefined);
			await items.load();
		}
		return found().id;
	};
	for (const [title, vaultId] of [
		['Teilen-Test', items.vaults.find((v) => !v.orgId).id],
		['Org-Teilen-Test', await vaultOf('Mobil-Org-Tresor', orgId)],
	]) {
		let entry = [...items.items.values()].find(
			(e) => e.item.title === title && !e.deletedAt
		);
		if (!entry) {
			const draft = await items.create('login', vaultId);
			draft.item.title = title;
			draft.item.sections[0].fields.find(
				(f) => f.id === 'username'
			).value = 'teilen@example.com';
			entry = await items.save(draft, draft.item);
		}
		const grants = await proven(() => api.listItemGrants(entry.id));
		for (const g of grants) await items.revokeItemGrant(entry.id, g.id);
	}
	const print = async (key) => cryptoApi.fingerprint(api.fromB64(key));
	console.log(`FINGERPRINT=${await print(person.key.publicKey)}`);
	console.log(`MEMBER_FINGERPRINT=${await print(memberKey.publicKey)}`);
	process.exit(0);
}

if (mode === 'reader') {
	const { id: orgId } = useOrgsStore().orgs.find(
		(o) => o.name === 'Lese-Org'
	);
	await useOrgsStore().afterSync();
	const found = () => items.vaults.find((v) => v.name === 'Lese-Tresor');
	if (!found()) {
		await items.createVault('Lese-Tresor', orgId);
		const members = await useVaultStore().withProof(() =>
			orgApi.listMembers(orgId)
		);
		const other = members.find((m) => m.email === process.argv[4]);
		await items.grant(found().id, other.memberId, 'read');
		const folder = await folderNamed('Archiv', null, found());
		const draft = await items.create('login', found().id);
		draft.item.title = 'Nur-Lesen-Test';
		await items.placeItem((await items.save(draft, draft.item)).id, folder);
	}
	console.log(`reader vault for ${process.argv[4]}`);
	process.exit(0);
}

if (mode === 'extras') {
	// What the edit flows make, left by an earlier run that failed: gone.
	for (const e of [...items.items.values()])
		if (['Mobil-Test', 'Switch Keller'].includes(e.item.title)) {
			if (!e.deletedAt) await items.trash(e.id);
			await items.purge(e.id);
		}
	// A custom type (M-Typauswahl) and attachments (M-Eintrag "Anhang laden"):
	// a short text and 25 MB, which the phone must stream.
	const data = useDataStore();
	if (
		!data
			.templates({ kind: 'user' })
			.some((e) => e.def.name === 'Netzwerkgerät')
	)
		await data.saveTemplate({ kind: 'user' }, null, {
			kind: 'template',
			name: 'Netzwerkgerät',
			icon: 'server',
			version: 0,
			sections: [
				{
					id: 'main',
					label: null,
					fields: [
						{
							id: 'hostname',
							type: 'text',
							label: 'Hostname',
							role: null,
							required: true,
							default: null,
							options: null,
						},
						{
							id: 'site',
							type: 'select',
							label: 'Standort',
							role: null,
							required: false,
							default: null,
							options: ['Keller', 'Büro'],
						},
					],
				},
			],
		});
	let note = [...items.items.values()].find(
		(e) => e.item.title === 'Anhänge' && !e.deletedAt
	);
	if (!note) {
		const draft = await items.create('note');
		draft.item.title = 'Anhänge';
		note = await items.save(draft, draft.item);
	}
	const have = (items.attachments.get(note.id) ?? []).map((a) => a.id);
	if (!have.length) {
		await items.uploadAttachment(
			note.id,
			new Blob(['Backup-Codes: 1111 2222 3333\n'], {
				type: 'text/plain',
			}),
			'backup-codes.txt'
		);
		const big = new Uint8Array(25 * 1024 * 1024);
		for (let i = 0; i < big.length; i += 65536)
			globalThis.crypto.getRandomValues(big.subarray(i, i + 65536));
		await items.uploadAttachment(
			note.id,
			new Blob([big], { type: 'application/octet-stream' }),
			'gross.bin'
		);
	}
	// The offline edit and its conflict start from these values each run.
	const offline = [...items.items.values()].find(
		(e) => e.item.title === 'Offline-Test' && !e.deletedAt
	);
	const draft = offline
		? { ...offline, item: JSON.parse(JSON.stringify(offline.item)) }
		: await items.create('login');
	draft.item.title = 'Offline-Test';
	for (const f of draft.item.sections.flatMap((x) => x.fields)) {
		if (f.id === 'username') f.value = 'offline@example.com';
		if (f.id === 'password') f.value = 'Start-Wort-1';
	}
	await items.save(draft, offline?.item ?? draft.item);
	console.log(`extras for ${email}`);
	process.exit(0);
}

if (mode === 'autofill') {
	// The autofill flows (Task 10): a login for the dev server's sign-in page
	// on localhost, with a code; the login an earlier save flow made goes.
	for (const e of [...items.items.values()])
		if (e.item.title === 'localhost') {
			if (!e.deletedAt) await items.trash(e.id);
			await items.purge(e.id);
		}
	const found = [...items.items.values()].find(
		(e) => e.item.title === 'Autofill-Test' && !e.deletedAt
	);
	const draft = found
		? { ...found, item: JSON.parse(JSON.stringify(found.item)) }
		: await items.create('login', items.vaults.find((v) => !v.orgId).id);
	draft.item.title = 'Autofill-Test';
	const values = {
		username: 'af-nutzer@example.com',
		password: 'Af-Wort-7Hq2',
		url: 'http://localhost:8088',
		totp: 'JBSWY3DPEHPK3PXP',
	};
	for (const f of draft.item.sections.flatMap((s) => s.fields))
		if (f.id in values) f.value = values[f.id];
	// No passkey of an earlier passkey run (Task 11) stays in it.
	for (const section of draft.item.sections)
		section.fields = section.fields.filter((f) => f.type !== 'passkey');
	await items.save(draft, found?.item ?? draft.item);
	console.log(`autofill items for ${email}`);
	process.exit(0);
}

// What vault/folders.yaml makes, left by an earlier run that failed: gone.
for (const e of [...items.items.values()])
	if (e.item.title === 'Ordner-Test') {
		if (!e.deletedAt) await items.trash(e.id);
		await items.purge(e.id);
	}
for (const c of useDataStore().collectionNodes({ kind: 'user' }))
	if (['Testkunden', 'Stammkunden', 'Nord', 'Norden'].includes(c.name))
		await useDataStore().deleteCollection({ kind: 'user' }, c.id);
await items.changeFolders(items.vaults.find((v) => !v.orgId).id, (list) =>
	list.filter(
		(f) => !['Testnetz', 'Heimnetz', 'Router', 'Keller'].includes(f.name)
	)
);

const privat = items.vaults.find((v) => !v.orgId).id;
const infra = await vaultNamed('Infrastruktur');
const buchhaltung = await vaultNamed('Buchhaltung');
const verteiler = await folderNamed('Verteiler', await folderNamed('Arbeit'));
const mandanten = await collectionNamed(
	'Mandanten',
	await collectionNamed('Kunden')
);

const ssh = await cryptoApi.importSshKey(
	new TextEncoder().encode(fixture('ssh/openssh_ed25519')),
	undefined
);

const seeds = [
	[
		'login',
		'GitHub',
		infra,
		{
			username: 'jona@nordlicht.example',
			password: LEAKED,
			url: 'https://github.com',
			totp: 'JBSWY3DPEHPK3PXP',
			notes: 'Konto der Organisation.',
		},
		{ lastUsedAt: new Date().toISOString() },
	],
	[
		'login',
		'Grafana',
		infra,
		{
			username: 'admin',
			password: 'sommer',
			url: 'https://grafana.nordlicht.example',
			totp: 'otpauth://totp/Grafana:admin?secret=GEZDGNBVGY3TQOJQ&period=30',
		},
		{ lastUsedAt: new Date(Date.now() - 60_000).toISOString() },
	],
	[
		'login',
		'Newsletter',
		privat,
		{ username: 'team@nordlicht.example', password: REUSED },
		{ folder: verteiler },
	],
	[
		'login',
		'Steuerportal',
		buchhaltung,
		{
			username: 'nordlicht-gmbh',
			password: REUSED,
			url: 'https://steuerportal.example',
		},
		{ favorite: true, collections: [mandanten] },
	],
	[
		'sshKey',
		'web-01 Deploy',
		infra,
		{
			key: {
				privateKey: ssh.privateOpenssh,
				publicKey: ssh.publicOpenssh,
				fingerprint: ssh.fingerprintSha256,
				keyType: ssh.algorithm,
				comment: ssh.comment,
				certificate: fixture('ssh-cert/window-cert.pub').trim(),
			},
		},
	],
	[
		'server',
		'web-01',
		infra,
		{
			host: 'web-01.nordlicht.example',
			port: '22',
			username: 'deploy',
			password: 'Deploy-Pw!93kd',
			sshKeyRef: 'web-01 Deploy',
		},
	],
	[
		'card',
		'Firmenkarte',
		buchhaltung,
		{
			cardholder: 'Nordlicht GmbH',
			number: '4111 1111 1111 4417',
			// This month: within the 30 days of "Läuft bald ab". shortcut: on the
			// 1st of a 31-day month it is 31 days away and not reminded.
			expiry: new Date().toISOString().slice(0, 7),
			cvv: '123',
			pin: '1234',
		},
	],
	[
		'identity',
		'Reisepass',
		privat,
		{
			firstName: 'Jona',
			lastName: 'Beck',
			email: 'jona@nordlicht.example',
			birthDate: '1990-04-12',
			address: {
				street: 'Hafenweg 1',
				city: 'Hamburg',
				postalCode: '20457',
				region: '',
				country: 'DE',
			},
		},
	],
	['note', 'Notiz Router', privat, { notes: 'Router im Keller, Schrank 2.' }],
	[
		'apiCredential',
		'Mail-API',
		infra,
		{
			token: 'tok_live_4f9a2c',
			url: 'https://api.mail.example',
			expires: '2027-06-30',
		},
	],
	[
		'database',
		'Kundendatenbank',
		infra,
		{
			dbType: 'MariaDB',
			host: 'db.nordlicht.example',
			port: '3306',
			database: 'kunden',
			username: 'app',
			password: 'Db-Pw!77xq',
		},
	],
	[
		'wifi',
		'Büro-WLAN',
		privat,
		{ ssid: 'Nordlicht-Gast', password: 'Wlan-Pw!2026', security: 'WPA' },
	],
	[
		'license',
		'Grafikprogramm',
		privat,
		{
			product: 'Grafik Pro',
			licenseKey: 'GP-1234-5678-9012',
			licensedTo: 'Jona Beck',
			validUntil: '2027-12-31',
		},
	],
	[
		'certificate',
		'TLS web-01',
		infra,
		{
			certificate:
				'-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
			privateKey:
				'-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----',
			validUntil: '2027-03-01',
		},
	],
	[
		'kubeconfig',
		'Cluster prod',
		infra,
		{ context: 'prod', kubeconfig: 'apiVersion: v1\nkind: Config' },
	],
];

for (const [type, title, vaultId, values, meta] of seeds) {
	// An item of an earlier run gets this run's values (the card's month).
	const found = [...items.items.values()].find(
		(e) => e.item.title === title && !e.deletedAt
	);
	const draft = found
		? { ...found, item: JSON.parse(JSON.stringify(found.item)) }
		: await items.create(type, vaultId);
	draft.item.title = title;
	for (const [id, value] of Object.entries(values)) {
		const field = draft.item.sections
			.flatMap((s) => s.fields)
			.find((f) => f.id === id);
		if (!field) throw new Error(`${type}: no field ${id}`);
		field.value = value;
	}
	// An account of an earlier version of this file gets the places too.
	if (found && meta?.folder) await items.placeItem(found.id, meta.folder);
	if (found && meta?.collections)
		await items.setMeta(found.id, { collections: meta.collections });
	if (found && JSON.stringify(found.item) === JSON.stringify(draft.item))
		continue;
	console.log(`${type}: ${title}`);
	const saved = await items.save(draft, found?.item ?? draft.item);
	if (meta?.folder) await items.placeItem(saved.id, meta.folder);
	else if (meta) await items.setMeta(saved.id, meta);
}
console.log(`seeded ${seeds.length} items for ${email}`);
process.exit(0);
