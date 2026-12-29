// The desktop app end to end, in the desktop container (`npm run e2e`):
// connect through the web app's /connect-desktop in MiniBrowser, unlock, read
// and edit, offline edits and the 401, lock, the SSH agent with OpenSSH, the
// local socket with the desktop-ipc example client and the CLI, the pairing
// of the browser extension, an account switch and a found update.
// One app session for all steps, in order; a failed step skips the rest.
import { spawn, spawnSync } from 'node:child_process';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { remote } from 'webdriverio';
import { APP, closeApp, openApp } from './app.mjs';
import {
	LOGIN_PASSWORD,
	MASTER_PASSWORD,
	SERVER,
	changeItem,
	createAccount,
	desktopCode,
	fieldValue,
	readItem,
	releaseDatabase,
	signIn,
	sql,
	startServer,
	stopServer,
	takeDatabase,
} from './server.mjs';

const URLS = '/tmp/wirevault-e2e-urls';
const CLIENT = '/workspace/target/debug/examples/client';
const CLI = '/workspace/target/debug/wirevault';
const SHOTS = resolve(process.env.WIREVAULT_E2E_SHOTS ?? 'test-results');
const WORK = '/tmp/wirevault-e2e-ssh';
const FIXTURE = resolve(
	'../../crates/core/tests/fixtures/import/bitwarden.json'
);
const MINIBROWSER = '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser';

mkdirSync(SHOTS, { recursive: true });

// Polls `fn` until it returns something truthy.
async function until(what, fn, ms = 20_000) {
	const end = Date.now() + ms;
	for (;;) {
		const value = await fn().catch(() => null);
		if (value) return value;
		if (Date.now() > end) throw new Error(`timeout: ${what}`);
		await sleep(200);
	}
}

// ---- The app's WebView.

let b = null;
const $ = (sel) => b.$(sel);
const exists = (sel) => $(sel).then((e) => e.isExisting());
const click = async (sel) => (await $(sel)).click();
// A DOM click: WireLayer's switch and checkbox hide their input.
const press = (sel) => b.execute((s) => document.querySelector(s).click(), sel);
const text = async (sel) => (await $(sel)).getText();
const go = (hash) => b.execute((h) => void (location.hash = h), hash);
const input = (id, tag = 'input') =>
	$(`[data-testid="${id}"] ${tag}, ${tag}[data-testid="${id}"]`);
async function fill(id, value, tag) {
	const field = await input(id, tag);
	await field.clearValue();
	await field.setValue(value);
}
async function shot(name) {
	await b.execute(async () => void (await document.fonts.ready));
	await sleep(300);
	await b.saveScreenshot(`${SHOTS}/desktop-${name}.png`);
	// The same screen in dark mode (`data-mode` as in WireLayer).
	const mode = (m) =>
		b.execute((x) => {
			if (x) document.documentElement.dataset.mode = x;
			else delete document.documentElement.dataset.mode;
		}, m);
	await mode('dark');
	await sleep(300);
	await b.saveScreenshot(`${SHOTS}/desktop-${name}-dark.png`);
	await mode(null);
}
// Every CSP violation of the page since the last reload.
const watchCsp = () =>
	b.execute(() => {
		window.__csp = [];
		document.addEventListener('securitypolicyviolation', (e) =>
			window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)
		);
	});
const cspViolations = () => b.execute(() => window.__csp);
// One value of the app's IndexedDB (`wirevault-local`), and all keys.
const stored = (key) =>
	b.execute(
		(k) =>
			new Promise((done, fail) => {
				const open = indexedDB.open('wirevault-local');
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const tx = open.result.transaction('values', 'readonly');
					const got =
						k === null
							? tx.objectStore('values').getAllKeys()
							: tx.objectStore('values').get(k);
					tx.oncomplete = () => {
						open.result.close();
						done(got.result ?? null);
					};
				};
			}),
		key
	);
const pageText = () => b.execute(() => document.body.innerText);

async function unlock() {
	await until('unlock page', () => exists('input[type="password"]'), 30_000);
	await (await $('input[type="password"]')).setValue(MASTER_PASSWORD);
	await click('button[type="submit"]');
	await until('vault', () => exists('[data-loaded="true"]'), 30_000);
}
async function lock() {
	const found = await b.execute(() => {
		const button = [...document.querySelectorAll('button')].find(
			(x) => x.textContent.trim() === 'Sperren'
		);
		button?.click();
		return !!button;
	});
	assert.ok(found, 'lock button');
	await until('locked', () => exists('input[type="password"]'));
}
async function newItem(type, title) {
	await go('#/');
	await until('vault', () => exists('[data-testid="new-item"]'));
	await click('[data-testid="new-item"]');
	await click(`[data-testid="type-${type}"]`);
	await until('editor', () => exists('[data-testid="title"]'));
	// The chooser fades out over the editor: a click on the editor before it
	// is gone lands on the chooser ("element click intercepted").
	await until(
		'chooser closed',
		async () => !(await exists('[data-testid="type-chooser"]'))
	);
	await fill('title', title);
}
async function save() {
	// A DOM click: a toast may cover the button.
	await press('[data-testid="save"]');
	// A new entry is in a dialog: it fades out over the details.
	await until(
		'saved',
		async () =>
			(await exists('[data-testid="item-detail"]')) &&
			!(await exists('[role="dialog"]'))
	);
}
async function openItem(title) {
	await go('#/');
	await until(`row ${title}`, () =>
		b.execute((t) => {
			const row = [
				...document.querySelectorAll('[data-testid="item-title"]'),
			].find((e) => e.textContent.trim() === t);
			row?.closest('a')?.click();
			return !!row;
		}, title)
	);
	await until('detail', () => exists('[data-testid="item-detail"]'));
}
// A field's value in the item view: beside the buttons, below the label.
const shown = (id) =>
	b.execute(
		(s) =>
			[...document.querySelector(s).firstElementChild.children]
				.slice(1)
				.map((e) => e.innerText)
				.join('\n')
				.trim(),
		`[data-testid="field-${id}"]`
	);

// Starts connecting in the app; the URL it opened in the "browser".
async function startConnect() {
	rmSync(URLS, { force: true });
	const address = await $('[data-testid="connect-form"] input');
	await address.clearValue();
	await address.setValue(SERVER);
	await click('[data-testid="connect-form"] button[type="submit"]');
	return new URL(
		await until(
			'browser url',
			async () =>
				existsSync(URLS) &&
				readFileSync(URLS, 'utf8').trim().split('\n')[0]
		)
	);
}
// Connects `account` without the page: its code, then the app's callback.
async function connectByApi(account) {
	const opened = await startConnect();
	await signIn(account);
	const code = await desktopCode(
		account,
		opened.searchParams.get('challenge')
	);
	const callback = new URL(
		`http://127.0.0.1:${opened.searchParams.get('port')}`
	);
	callback.pathname = '/callback';
	callback.searchParams.set('code', code);
	callback.searchParams.set('state', opened.searchParams.get('state'));
	assert.equal((await fetch(callback)).status, 200);
}

// ---- OpenSSH and the socket client against the app.

function run(args, env = {}) {
	return new Promise((done) => {
		const child = spawn(args[0], args.slice(1), {
			cwd: WORK,
			env: { ...process.env, ...env },
		});
		let out = '';
		let err = '';
		child.stdout.on('data', (d) => (out += d));
		child.stderr.on('data', (d) => (err += d));
		child.on('exit', (code) => done({ code, out, err }));
	});
}
let agent = '';
const ssh = (...args) => run(args, { SSH_AUTH_SOCK: agent });
const sign = (file) =>
	ssh('ssh-keygen', '-Y', 'sign', '-n', 'file', '-f', 'key.pub', file);
const verify = (file) =>
	run([
		'sh',
		'-c',
		`ssh-keygen -Y verify -f allowed -I tester -n file -s ${file}.sig < ${file}`,
	]);
let socket = '';
async function client(...args) {
	const got = await run([CLIENT, socket, ...args]);
	return {
		...got,
		lines: got.out.trim().split('\n').filter(Boolean).map(JSON.parse),
	};
}
// The open approval dialog (`agent` or `ipc`): waits, then clicks `button`
// after the dialog's 500 ms guard. Returns the dialog's text.
// A closing dialog has no request id any more.
async function answer(kind, button) {
	const open = `[data-testid="${kind}-approval"][data-request-id]`;
	await until(`${kind} dialog`, () => exists(open), 15_000);
	// textContent: WebDriver's text is empty while the dialog fades in.
	const shownText = await b.execute(
		(s) => document.querySelector(s).textContent,
		open
	);
	await sleep(700);
	await click(`${open} [data-testid="${button}"]`);
	return shownText;
}
const requestId = () =>
	b.execute(
		() =>
			document.querySelector('[data-request-id]')?.dataset.requestId ??
			null
	);

// ---- The steps.

let broken = false;
function step(name, fn) {
	test(name, async (t) => {
		if (broken) return t.skip('an earlier step failed');
		try {
			await fn(t);
		} catch (error) {
			broken = true;
			const slug = name.replace(/\W+/g, '-').slice(0, 40);
			await b
				?.saveScreenshot(`${SHOTS}/desktop-failed-${slug}.png`)
				.catch(() => {});
			throw error;
		}
	});
}

after(async () => {
	if (b) await closeApp(b).catch(() => {});
	await releaseDatabase();
});

let alice = null;
let bob = null;
const queueKey = () => `pending ${SERVER} ${alice.userId}`;

step('setup: suite lock, empty e2e database, server, account', async () => {
	await takeDatabase();
	await startServer();
	alice = await createAccount('alice@example.test');
	b = await openApp();
	await until(
		'connect page',
		() => exists('[data-testid="connect-form"]'),
		20_000
	);
	await b.execute(() => {
		localStorage.setItem('wirevault.locale', 'de');
		location.reload();
	});
	await until(
		'connect page',
		() => exists('[data-testid="connect-form"]'),
		20_000
	);
	await watchCsp();
});

step(
	'connects through /connect-desktop, which never redirects without a click',
	async () => {
		const opened = await startConnect();
		assert.equal(opened.origin, SERVER);
		assert.equal(opened.pathname, '/connect-desktop');
		await shot('connect-waiting');
		const driver = spawn('WebKitWebDriver', ['--port=4446'], {
			stdio: 'ignore',
		});
		let web = null;
		try {
			await until('MiniBrowser driver', () =>
				fetch('http://127.0.0.1:4446/status').then((r) => r.ok)
			);
			web = await remote({
				hostname: '127.0.0.1',
				port: 4446,
				logLevel: 'error',
				capabilities: {
					browserName: 'MiniBrowser',
					// WebKitWebDriver refuses WebDriver BiDi's `webSocketUrl`.
					'wdio:enforceWebDriverClassic': true,
					'webkitgtk:browserOptions': {
						binary: MINIBROWSER,
						args: ['--automation'],
					},
				},
			});
			await web.url(opened.href);
			// Signed out: the sign-in page, which comes back to the connect page.
			await until('sign-in page', () =>
				web.$('input[type="email"]').isExisting()
			);
			await web.$('input[type="email"]').setValue(alice.email);
			await web.$('input[type="password"]').setValue(LOGIN_PASSWORD);
			await web.$('button[type="submit"]').click();
			await until('connect page', () =>
				web.$('[data-testid="connect-desktop"]').isExisting()
			);
			// Review Focus 5: nothing happens without the click.
			await sleep(3_000);
			assert.equal(
				new URL(await web.getUrl()).pathname,
				'/connect-desktop'
			);
			assert.ok(
				await exists('[data-testid="connect-cancel"]'),
				'app still waits'
			);
			await web.saveScreenshot(`${SHOTS}/desktop-connect-page.png`);
			await web.$('[data-testid="connect-desktop"]').click();
			await until('callback', async () =>
				(await web.getUrl()).startsWith('http://127.0.0.1:')
			);
		} finally {
			await web?.deleteSession().catch(() => {});
			driver.kill();
		}
		await until(
			'unlock page',
			() => exists('input[type="password"]'),
			30_000
		);
		// The unlock row names the account (the exchange brought it), the
		// server's host is the second line.
		const row = await b.execute(
			() =>
				document.querySelector('[data-testid="account-row"]')
					?.textContent
		);
		assert.ok(row.includes(alice.email), `account name in "${row}"`);
		assert.ok(row.includes(new URL(SERVER).host), `host in "${row}"`);
		await shot('unlock');
	}
);

step(
	'unlocks, reads and edits an item; pickers, Markdown and a toast keep the CSP',
	async () => {
		await unlock();
		await newItem('login', 'Bank');
		await fill('value-username', 'alice');
		await fill('value-password', 'pw-1');
		await fill(
			'value-notes',
			'**fett** und [Link](https://example.org)',
			'textarea'
		);
		await save();
		assert.equal(await shown('username'), 'alice');
		assert.equal(await text('[data-testid="field-notes"] strong'), 'fett');
		await shot('vault');

		await click('[data-testid="edit"]');
		await until('editor', () => exists('[data-testid="item-editor"]'));
		await fill('value-username', 'alice-2');
		await save();
		assert.equal(await shown('username'), 'alice-2');
		assert.equal(
			fieldValue((await readItem(alice, 'Bank')).item, 'username'),
			'alice-2'
		);

		// Another client changes the password while the app edits it: saved
		// merged, the collision named in a toast.
		await click('[data-testid="edit"]');
		await until('editor', () => exists('[data-testid="item-editor"]'));
		await fill('value-password', 'pw-app');
		await changeItem(alice, 'Bank', { password: 'pw-api' });
		await save();
		await until('toast', () =>
			exists('[data-scope="toast"][data-part="root"]')
		);
		await shot('toast');
		const toast = await text('[data-scope="toast"][data-part="root"]');
		assert.match(toast, /Änderungen zusammengeführt/);
		assert.match(
			toast,
			/auf beiden Seiten geändert, deine Fassung wurde behalten: Passwort\./
		);
		// The warning toast stays; it would cover the picker triggers below.
		await press('[data-scope="toast"][data-part="root"] button');
		await until(
			'toast closed',
			async () =>
				!(await exists('[data-scope="toast"][data-part="root"]'))
		);

		// Month and date pickers open their popovers.
		for (const [type, title, field] of [
			['card', 'Karte', 'expiry'],
			['identity', 'Ich', 'birthDate'],
		]) {
			await newItem(type, title);
			await click(`[data-testid="field-${field}"] [data-part="trigger"]`);
			const popup = '[data-part="content"][data-state="open"]';
			await until(`${field} popover`, () => exists(popup));
			await shot(`picker-${field}`);
			// A DOM click: the popover may open above the window's edge.
			await press(
				`${popup} [data-part="table-cell-trigger"][data-selectable]`
			);
			await until('popover closed', async () => !(await exists(popup)));
			await save();
			assert.match(await shown(field), /\d/);
		}
		assert.deepEqual(await cspViolations(), []);
	}
);

step('exports into Downloads and imports through the file input', async () => {
	const downloads = resolve(homedir(), 'Downloads');
	const csvFiles = () =>
		existsSync(downloads)
			? readdirSync(downloads).filter((f) => f.endsWith('.csv'))
			: [];
	await go('#/transfer');
	await until('export panel', () => exists('[data-testid="export-csv"]'));
	await click('[data-testid="export-csv"]');
	await until('csv confirm', () => exists('[data-testid="csv-confirm"]'));
	await press('[role="dialog"] input[type="checkbox"]');
	await click('[data-testid="csv-confirm"]');
	const [file] = await until(
		'csv download',
		async () => csvFiles().length && csvFiles()
	);
	assert.match(readFileSync(resolve(downloads, file), 'utf8'), /Bank/);
	assert.match(await b.execute(() => location.href), /#\/transfer$/);

	await (
		await $('[data-testid="import-wizard"] input[type="file"]')
	).addValue(FIXTURE);
	await until('import preview', () =>
		exists('[data-testid="import-preview"]')
	);
	await click('[data-testid="import-start"]');
	await until(
		'import done',
		() => exists('[data-testid="import-done"]'),
		30_000
	);
	assert.deepEqual(await cspViolations(), []);
});

step(
	'offline: reads and edits, sends when back, merges a change made meanwhile',
	async () => {
		await stopServer();
		await openItem('Bank');
		assert.equal(await shown('username'), 'alice-2');
		// A DOM click: the offline banner appears when the first request after
		// the stop fails (often the sync the app fetches 500 ms after the last
		// write), maybe just now, and pushes the button down under a WebDriver
		// click aimed at its old place.
		await press('[data-testid="edit"]');
		await until('editor', () => exists('[data-testid="item-editor"]'));
		await fill('value-username', 'alice-offline');
		await fill('value-password', 'pw-offline');
		await save();
		await until('queued', () => exists('[data-testid="pending"]'));
		assert.ok(await exists('[data-testid="offline"]'), 'offline hint');
		assert.equal(await shown('username'), 'alice-offline');
		const queue = JSON.stringify(await stored(queueKey()));
		assert.match(queue, /wv1\./);
		for (const plain of ['alice-offline', 'pw-offline', 'Bank'])
			assert.ok(
				!queue.includes(plain),
				`queue holds ${plain} in plain text`
			);
		await shot('offline-pending');

		// Disconnecting asks first while changes wait; "Verbunden bleiben"
		// leaves everything as it is.
		await go('#/settings');
		await until('disconnect', () => exists('[data-testid="disconnect"]'));
		// A page without `flush`: the pending card is inset once.
		await shot('settings-pending');
		await click('[data-testid="disconnect"]');
		await until('disconnect dialog', () =>
			b.execute(() =>
				document.body.innerText.includes(
					'Änderung verwerfen und trennen?'
				)
			)
		);
		await shot('disconnect-pending');
		await b.execute(() =>
			[...document.querySelectorAll('button')]
				.find((x) => x.textContent.trim() === 'Verbunden bleiben')
				?.click()
		);
		await until(
			'dialog closed',
			async () => !(await pageText()).includes('verwerfen und trennen?')
		);
		await go('#/');

		// Review Focus 1: another client changes the same item meanwhile, one
		// field the same, one another.
		await startServer();
		await changeItem(alice, 'Bank', {
			password: 'pw-other',
			notes: 'note-api',
		});
		await click('[data-testid="pending-send"]');
		await until(
			'sent',
			async () => !(await exists('[data-testid="pending"]')),
			30_000
		);
		await until('conflict notice', () =>
			exists('[data-testid="pending-conflict"]')
		);
		await shot('offline-merged');
		const merged = (await readItem(alice, 'Bank')).item;
		assert.equal(fieldValue(merged, 'username'), 'alice-offline');
		assert.equal(fieldValue(merged, 'notes'), 'note-api');
		assert.equal((await stored(queueKey()))?.length ?? 0, 0);
	}
);

step(
	'a 401 keeps the waiting changes until the same account connects again',
	async () => {
		await stopServer();
		await openItem('Bank');
		// A DOM click: the offline banner appears when the first request after
		// the stop fails (often the sync the app fetches 500 ms after the last
		// write), maybe just now, and pushes the button down under a WebDriver
		// click aimed at its old place.
		await press('[data-testid="edit"]');
		await until('editor', () => exists('[data-testid="item-editor"]'));
		await fill('value-username', 'alice-401');
		await save();
		await until('queued', () => exists('[data-testid="pending"]'));
		// The app's session ends at the server meanwhile.
		await sql(
			"DELETE FROM Session WHERE userId = ? AND userAgent LIKE 'WireVault desktop%'",
			[alice.userId]
		);
		await startServer();
		await click('[data-testid="pending-send"]');
		await until(
			'expired',
			() => exists('[data-testid="connect-expired"]'),
			30_000
		);
		assert.equal((await stored(queueKey()))?.length, 1);

		await connectByApi(alice);
		await unlock();
		await until(
			'sent',
			async () => !(await exists('[data-testid="pending"]')),
			30_000
		);
		assert.equal(
			fieldValue((await readItem(alice, 'Bank')).item, 'username'),
			'alice-401'
		);
	}
);

step('locks', async () => {
	await lock();
	assert.ok(
		!(await exists('[data-testid="item-title"]')),
		'nothing of the vault shown'
	);
	await unlock();
});

step(
	'SSH agent: stale socket, ssh-add -L, approve, deny, two at once, second start, foreign file',
	async () => {
		rmSync(WORK, { recursive: true, force: true });
		mkdirSync(WORK);
		await newItem('sshKey', 'Deploy key');
		await b.execute(() =>
			[...document.querySelectorAll('[data-testid="ssh-mode"] *')]
				.find((x) => x.textContent.trim() === 'Neu erzeugen')
				?.click()
		);
		await click('[data-testid="ssh-generate"]');
		await until(
			'generated',
			() => exists('[data-testid="ssh-replace"]'),
			30_000
		);
		await save();

		const agentRunning = async () =>
			/IdentityAgent (\S+)/.exec(await pageText())?.[1] ?? null;
		const toggleAgent = () => press('[data-testid="agent-enabled"]');
		await go('#/settings');
		await until('agent section', () =>
			exists('[data-testid="agent-enabled"]')
		);
		await toggleAgent();
		agent = await until('agent address', agentRunning);
		await toggleAgent();
		await until('agent off', async () => !existsSync(agent));

		// Review Focus 3: a socket left by a crash (nobody listens) is replaced.
		const crashed = spawn('node', [
			'-e',
			"require('net').createServer().listen(process.argv[1])",
			agent,
		]);
		await until('stale socket', async () => existsSync(agent));
		crashed.kill('SIGKILL');
		await new Promise((done) => crashed.once('exit', done));
		assert.ok(lstatSync(agent).isSocket());
		await toggleAgent();
		await until('agent on', agentRunning);
		assert.ok(!(await exists('[data-testid="agent-error"]')));
		await shot('settings');

		const offer = await until('offer switch', () =>
			b.execute(
				() =>
					document
						.querySelector('[data-testid^="agent-offer-"]')
						?.getAttribute('data-testid') ?? null
			)
		);
		await press(`[data-testid="${offer}"]`);
		const listed = await until('ssh-add -L', async () => {
			const got = await ssh('ssh-add', '-L');
			return got.code === 0 && got.out.trim();
		});
		assert.equal(listed.split('\n').length, 1);
		writeFileSync(`${WORK}/key.pub`, `${listed}\n`);
		writeFileSync(`${WORK}/allowed`, `tester ${listed}\n`);
		for (const name of ['a', 'b', 'c', 'd'])
			writeFileSync(`${WORK}/${name}`, `${name}\n`);
		await go('#/');

		// Approved once: signed and verified.
		let signing = sign('a');
		const dialog = await answer('agent', 'agent-once');
		assert.match(dialog, /Deploy key/);
		assert.equal((await signing).code, 0);
		assert.equal((await verify('a')).code, 0);

		// Denied: no signature.
		signing = sign('b');
		await answer('agent', 'agent-deny');
		assert.notEqual((await signing).code, 0);
		assert.ok(!existsSync(`${WORK}/b.sig`));

		// Review Focus 2: two at once, one dialog after the other.
		const first = sign('c');
		const second = sign('d');
		await until('first dialog', () => exists('[data-request-id]'));
		const one = await requestId();
		await shot('agent-dialog');
		// The second waits: while the first is open the dialog stays the
		// first one, and neither request is signed.
		await sleep(2000);
		assert.equal(await requestId(), one, 'the second request waits');
		assert.ok(
			!existsSync(`${WORK}/c.sig`) && !existsSync(`${WORK}/d.sig`),
			'nothing signed before the first answer'
		);
		await answer('agent', 'agent-once');
		await until('second dialog', async () => {
			const id = await requestId();
			return id && id !== one;
		});
		await answer('agent', 'agent-once');
		const [c, d] = await Promise.all([first, second]);
		assert.equal(c.code, 0);
		assert.equal(d.code, 0);
		assert.equal((await verify('c')).code, 0);
		assert.equal((await verify('d')).code, 0);

		// Review Focus 3: a second start hands over and leaves the agent alone.
		const again = spawnSync(APP, [], { timeout: 10_000 });
		assert.equal(again.status, 0);
		assert.equal((await ssh('ssh-add', '-L')).out.trim(), listed);

		// A file that is not ours stays and is reported.
		await go('#/settings');
		await until('agent section', () =>
			exists('[data-testid="agent-enabled"]')
		);
		await toggleAgent();
		await until('agent off', async () => !existsSync(agent));
		writeFileSync(agent, 'not a socket\n');
		await toggleAgent();
		await until('agent error', () => exists('[data-testid="agent-error"]'));
		assert.match(
			await text('[data-testid="agent-error"]'),
			/nicht von WireVault/
		);
		assert.equal(readFileSync(agent, 'utf8'), 'not a socket\n');
		await shot('agent-foreign');
		// What the user sees matches the next click: on with the error, so
		// the click switches it off; then on again starts it.
		const agentSwitch = () =>
			b.execute(() => {
				const input = document.querySelector(
					'[data-testid="agent-enabled"]'
				);
				return [
					input.closest('[data-part="root"]').dataset.state,
					input.checked,
				];
			});
		assert.deepEqual(await agentSwitch(), ['checked', true]);
		rmSync(agent);
		await toggleAgent();
		await until(
			'error gone',
			async () => !(await exists('[data-testid="agent-error"]'))
		);
		assert.deepEqual(await agentSwitch(), ['unchecked', false]);
		assert.ok(!existsSync(agent), 'off starts nothing');
		await toggleAgent();
		await until('agent on', agentRunning);
		assert.deepEqual(await cspViolations(), []);
	}
);

step('socket: read with approval in the app, locked while locked', async () => {
	await go('#/settings');
	await until('ipc section', () => exists('[data-testid="ipc-enabled"]'));
	await press('[data-testid="ipc-enabled"]');
	socket = await until('socket address', async () =>
		(await text('[data-testid="ipc-address"]')).trim()
	);
	await go('#/');

	let running = client('list');
	await answer('ipc', 'ipc-once');
	let got = await running;
	assert.equal(got.code, 0);
	const bank = got.lines[1].items.find((i) => i.title === 'Bank');
	assert.ok(bank, 'Bank listed');

	running = client('read', bank.itemId, 'username');
	await until('read dialog', requestId, 15_000);
	await shot('program-dialog');
	const dialog = await answer('ipc', 'ipc-once');
	assert.match(dialog, /Bank/);
	got = await running;
	assert.equal(got.code, 0);
	assert.equal(got.lines[1].value, 'alice-401');
	await until(
		'dialog closed',
		async () => !(await exists('[data-testid="ipc-approval"]'))
	);

	await lock();
	got = await client('read', bank.itemId, 'username');
	assert.equal(got.lines[1].error, 'locked');
	assert.ok(
		!(await exists('[data-testid="ipc-approval"]')),
		'no dialog while locked'
	);
	await unlock();
});

// The extension's side as its native messaging host speaks it on the
// socket: pair, reveal, paired. The app shows the code; the test refuses.
step('pairing a browser extension shows its code in the app', async () => {
	await go('#/settings');
	await until('extension section', () =>
		exists('[data-testid="extension-enabled"]')
	);
	await press('[data-testid="extension-enabled"]');
	await until('extension on', () => exists('[data-testid="extension-mode"]'));
	const line = createConnection(socket);
	const answers = createInterface({ input: line })[Symbol.asyncIterator]();
	const send = (id, op) =>
		line.write(`${JSON.stringify({ v: 1, id, ...op })}\n`);
	const next = async () => JSON.parse((await answers.next()).value);
	try {
		send(1, {
			op: 'extension.pair',
			publicKey: Buffer.alloc(32, 5).toString('base64url'),
			label: 'Firefox',
			server: SERVER,
			userId: alice.userId,
		});
		assert.equal((await next()).ok, true, 'pair');
		send(2, {
			op: 'extension.reveal',
			nonce: Buffer.alloc(32, 4).toString('base64url'),
		});
		assert.equal((await next()).ok, true, 'reveal');
		send(3, { op: 'extension.paired' });
		await until('pairing dialog', requestId, 15_000);
		await shot('pairing-dialog');
		assert.match(await answer('ipc', 'ipc-deny'), /Firefox/);
		assert.equal((await next()).ok, false, 'refused');
	} finally {
		line.destroy();
	}
	await until(
		'dialog closed',
		async () => !(await exists('[data-testid="ipc-approval"]'))
	);
	await press('[data-testid="extension-enabled"]');
	await go('#/');
});

step(
	'the CLI in the desktop mode reads after approval in the app; a refusal is exit code 6',
	async () => {
		const cli = (...args) => run([CLI, '--mode', 'desktop', ...args]);
		// Each of its reads is a `list` and a `read`, each with its dialog.
		const approve = async (readButton) => {
			const list = await until('list dialog', requestId, 15_000);
			await answer('ipc', 'ipc-once');
			await until('read dialog', async () => {
				const id = await requestId();
				return id && id !== list;
			});
			return answer('ipc', readButton);
		};

		let running = cli('item', 'list', '--json');
		await answer('ipc', 'ipc-once');
		let got = await running;
		assert.equal(got.code, 0, got.err);
		const bank = JSON.parse(got.out).find((i) => i.title === 'Bank');
		const reference = `wv://${bank.vault}/Bank/username`;

		running = cli('read', reference);
		const dialog = await approve('ipc-once');
		assert.match(dialog, /Bank/);
		assert.match(dialog, /target\/debug\/wirevault/);
		got = await running;
		assert.equal(got.code, 0, got.err);
		assert.equal(got.out, 'alice-401');

		running = cli('read', reference);
		await approve('ipc-deny');
		got = await running;
		assert.equal(got.code, 6, got.err);
		assert.equal(got.out, '');
		assert.match(got.err, /refused in the WireVault desktop app/);
		await until(
			'dialog closed',
			async () => !(await exists('[data-testid="ipc-approval"]'))
		);
	}
);

step(
	'disconnect, then another account sees nothing of the old one',
	async () => {
		await go('#/settings');
		await until('disconnect', () => exists('[data-testid="disconnect"]'));
		await click('[data-testid="disconnect"]');
		await until('connect page', () =>
			exists('[data-testid="connect-form"]')
		);

		bob = await createAccount('bob@example.test');
		await connectByApi(bob);
		await unlock();
		assert.equal((await b.$$('[data-testid="item-title"]')).length, 0);
		assert.ok(!(await exists('[data-testid="pending"]')));
		await go('#/settings');
		await until('agent section', () =>
			exists('[data-testid="agent-enabled"]')
		);
		assert.ok(
			!(await exists('[data-testid^="agent-offer-"]')),
			'no offered keys'
		);
		if (existsSync(agent))
			assert.equal((await ssh('ssh-add', '-L')).code, 1);
		const keys = JSON.stringify(await stored(null));
		const local = await b.execute(() =>
			JSON.stringify({ ...localStorage })
		);
		assert.ok(!keys.includes(alice.userId), `IndexedDB keeps ${keys}`);
		assert.ok(
			!local.includes(alice.userId),
			'localStorage keeps the old account'
		);
		await shot('second-account');
		assert.deepEqual(await cspViolations(), []);
	}
);

// The E2E build has an updater (e2e/updater.json) whose server answers only
// in this step: the check at start failed silently, "Nach Updates suchen"
// finds 9.9.9. Nothing is installed; no file is signed for the build's key.
step('a found update shows in the settings and as a notice', async () => {
	const latest = JSON.stringify({
		version: '9.9.9',
		notes: 'Neu: Updates aus der E2E',
		platforms: {
			'linux-x86_64': {
				url: 'http://127.0.0.1:8099/none',
				signature: 'none',
			},
		},
	});
	const server = createServer((_, response) => response.end(latest));
	await new Promise((done) => server.listen(8099, '127.0.0.1', done));
	try {
		await go('#/settings');
		await until('update check', () =>
			b.execute(() => {
				const button = [...document.querySelectorAll('button')].find(
					(x) => x.textContent.trim() === 'Nach Updates suchen'
				);
				button?.click();
				return !!button;
			})
		);
		await until('update notice', () =>
			exists('[data-testid="update-notice"]')
		);
		await shot('update');
		// The settings' own card further down, with the notes.
		assert.ok(
			await b.execute(() => {
				const found = [...document.querySelectorAll('p')].find((p) =>
					p.textContent.includes('Version 9.9.9 ist verfügbar')
				);
				found?.scrollIntoView({ block: 'center' });
				return !!found;
			}),
			'update card'
		);
		await shot('update-settings');
	} finally {
		server.close();
	}
});
