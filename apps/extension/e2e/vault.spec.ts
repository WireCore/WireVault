import {
	chromium,
	expect,
	test,
	type BrowserContext,
	type Page,
} from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertE2eDatabase } from '../../web/e2e/database';
import {
	ADMIN,
	GUEST,
	MASTER_PASSWORD,
	begin,
	createOrg,
	invite,
	join as joinOrg,
	newItem,
	openOrg,
	readCodesAndContinue,
	save,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';

// What `page.evaluate` runs on an extension page has the `chrome` API.
declare const chrome: typeof browser;

// Needs the e2e build (`npm run build:e2e`), see connect.spec.ts.
const SERVER = 'http://localhost:8080';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');
const TITLE = 'Bank of Testing';
const USER = 'ann@bank.test';
const SECRET = 'Only-in-the-vault-7Qx2';

test.setTimeout(240_000);

// Every test starts on an empty database (the first account is the admin).
test.beforeEach(() => {
	assertE2eDatabase();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

// A browser profile in `dir` (kept for a restart) with the extension.
async function launch(dir: string) {
	const context = await chromium.launchPersistentContext(dir, {
		channel: 'chromium',
		baseURL: SERVER,
		args: [
			`--disable-extensions-except=${extensionPath}`,
			`--load-extension=${extensionPath}`,
		],
	});
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent('serviceworker'));
	const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
	return { context, popupUrl };
}

// Connects through the web app (signed in in this browser); the popup then
// shows the unlock form.
async function connectExtension(context: BrowserContext, popupUrl: string) {
	const popup = await context.newPage();
	await popup.goto(popupUrl);
	await popup.getByLabel('Server address').fill(SERVER);
	const [tab] = await Promise.all([
		context.waitForEvent('page'),
		popup.getByRole('button', { name: 'Connect', exact: true }).click(),
	]);
	await tab.getByTestId('connect-extension').click();
	await expect(tab.getByTestId('connect-done')).toBeVisible();
	await tab.close();
	await popup.reload();
	return popup;
}

async function unlock(popup: Page, password: string) {
	await popup.getByLabel('Master password').fill(password);
	await popup.getByRole('button', { name: 'Unlock' }).click();
}

// As Chrome does after about 30 s without events (spike Q4).
async function stopServiceWorker(page: Page) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('ServiceWorker.enable');
	await cdp.send('ServiceWorker.stopAllWorkers');
	await cdp.detach();
}

// An alarm of the extension, now, as the browser would fire it.
const fire = (page: Page, name: string) =>
	page.evaluate(
		(alarm) => chrome.alarms.create(alarm, { when: Date.now() }),
		name
	);

const dumpStorage = (page: Page) =>
	page.evaluate(async () =>
		JSON.stringify([
			await chrome.storage.local.get(null),
			await chrome.storage.session.get(null),
		])
	);

// The token and the offline copy (utils/idb.ts): the extension's IndexedDB,
// which content scripts cannot open. With `changed`, those values are
// written first.
const ownValues = (page: Page, changed: Record<string, unknown> = {}) =>
	page.evaluate(async (write) => {
		const db = await new Promise<IDBDatabase>((done, fail) => {
			// As utils/idb.ts opens it: a first open creates the store.
			const request = indexedDB.open('wirevault-local', 1);
			request.onupgradeneeded = () =>
				request.result.createObjectStore('values');
			request.onsuccess = () => done(request.result);
			request.onerror = () => fail(new Error('INDEXEDDB'));
		});
		const tx = db.transaction('values', 'readwrite');
		const store = tx.objectStore('values');
		for (const [k, v] of Object.entries(write)) store.put(v, k);
		const cache = store.get('cache');
		const connection = store.get('connection');
		await new Promise((done) => (tx.oncomplete = done));
		db.close();
		return {
			cache: cache.result as unknown,
			connection: connection.result as unknown,
		};
	}, changed);

test('unlocks with the master password, finds and shows an item, keeps nothing decrypted, outlasts a stopped service worker and locks', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	let { context, popupUrl } = await launch(dir);
	try {
		const web = await context.newPage();
		await web.goto('/');
		await expect(web).toHaveURL(/\/setup$/);
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		await newItem(web, 'login', TITLE);
		await web.getByTestId('value-username').fill(USER);
		await web.getByTestId('value-password').fill(SECRET);
		await web.getByTestId('value-url').fill('https://bank.example/login');
		await save(web);
		await newItem(web, 'note', 'Shopping list');
		await save(web);
		await web.close();

		const popup = await connectExtension(context, popupUrl);
		const items = popup.getByTestId('item');
		// Locked: the unlock form, nothing else (Review Focus 3).
		await expect(popup.getByTestId('unlock-form')).toBeVisible();
		await expect(popup.getByTestId('popup-error')).toHaveCount(0);

		await unlock(popup, 'Not-the-master-password-1');
		await expect(popup.getByTestId('popup-error')).toHaveText(
			'Wrong master password.'
		);
		await expect(popup.getByTestId('unlock-form')).toBeVisible();

		await unlock(popup, MASTER_PASSWORD);
		await expect(items).toHaveCount(2);
		await popup.getByTestId('search').fill('bank.exa');
		await expect(items).toHaveCount(1);
		await items.click();
		const detail = popup.getByTestId('item-detail');
		await expect(detail.getByTestId('field-username')).toContainText(USER);
		await expect(detail.getByTestId('field-password')).not.toContainText(
			SECRET
		);

		// Copied, and emptied again by the clipboard alarm (30 s later). The
		// clipboard is read on a web page: an extension origin cannot be
		// granted the permission.
		await context.grantPermissions(['clipboard-read'], { origin: SERVER });
		const reader = await context.newPage();
		await reader.goto('/health');
		const clipboard = async () => {
			await reader.bringToFront();
			return reader.evaluate(() => navigator.clipboard.readText());
		};
		await popup.bringToFront();
		await detail
			.getByTestId('field-password')
			.getByRole('button', { name: 'Copy Password' })
			.click();
		await expect.poll(clipboard).toBe(SECRET);
		await fire(popup, 'clipboard');
		await expect.poll(clipboard).toBe('');
		await reader.close();

		// The offline copy is there, sealed, out of the content scripts'
		// reach with the token; nothing decrypted anywhere.
		const stored = await dumpStorage(popup);
		const own = JSON.stringify(await ownValues(popup));
		expect(own).toContain('/api/v1/sync');
		expect(own).toContain('"token"');
		expect(stored).not.toContain('/api/v1/sync');
		expect(stored).not.toContain('token');
		for (const plain of [TITLE, USER, SECRET, 'Shopping list']) {
			expect(stored).not.toContain(plain);
			expect(own).not.toContain(plain);
		}

		// The browser stops the service worker: still unlocked (Review
		// Focus 4; the background's part is in the key request test).
		await stopServiceWorker(popup);
		await popup.reload();
		await expect(items).toHaveCount(2);
		await expect(popup.getByTestId('unlock-form')).toHaveCount(0);

		// Offline, past the 30 s: the sealed copy is read back, with a hint.
		// The server becomes unreachable (a closed port; the browser's
		// network emulation hangs extension pages).
		const offline = async (port: string) => {
			const { cache, connection } = (await ownValues(popup)) as {
				cache: Record<string, { at: number }>;
				connection: { server: string };
			};
			for (const kept of Object.values(cache)) kept.at = 0;
			connection.server = connection.server.replace(/:\d+$/, port);
			await ownValues(popup, { cache, connection });
		};
		await offline(':9');
		await popup.reload();
		await expect(items).toHaveCount(2);
		await expect(popup.getByTestId('offline')).toBeVisible();
		await offline(':8080');

		// Auto-lock: the alarm locks and empties storage.session.
		await fire(popup, 'lock');
		await expect(popup.getByTestId('unlock-form')).toBeVisible();
		expect(
			await popup.evaluate(() => chrome.storage.session.get(null))
		).toEqual({});

		// Unlocked again, then the browser ends: locked after the restart.
		await unlock(popup, MASTER_PASSWORD);
		await expect(items).toHaveCount(2);
		await context.close();
		({ context, popupUrl } = await launch(dir));
		const again = await context.newPage();
		await again.goto(popupUrl);
		await expect(again.getByTestId('unlock-form')).toBeVisible();
		await expect(again.getByTestId('connected')).toHaveText(
			'Connected to localhost:8080'
		);
	} finally {
		await context.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test('after the browser stopped the service worker, the background syncs and fulfils a key request', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const { context, popupUrl } = await launch(dir);
	const guestBrowser = await chromium.launch();
	try {
		const org = 'Extension Org';
		const owner = await context.newPage();
		await createOrg(owner, org);
		const link = await invite(owner, GUEST);
		// The owner's web client is gone: it fulfils no key request.
		await owner.close();

		const popup = await connectExtension(context, popupUrl);
		await unlock(popup, MASTER_PASSWORD);
		await expect(popup.getByTestId('vault')).toBeVisible();
		await stopServiceWorker(popup);

		// The guest joins; its membership key makes a key request for the
		// "All members" team that only the owner's extension can fulfil.
		const guest = await (
			await guestBrowser.newContext({ baseURL: SERVER })
		).newPage();
		await joinOrg(guest, link, GUEST);
		const allMembers = guest
			.locator('li[data-testid^="team-"]')
			.filter({ has: guest.getByRole('button', { name: 'All members' }) })
			.getByTestId('team-status');
		await openOrg(guest, org, 'Teams');
		await expect(allMembers).toHaveText('waiting for the team key');
		await expect(async () => {
			// The 5-minute sync alarm, early.
			await fire(popup, 'sync');
			await begin(guest);
			await openOrg(guest, org, 'Teams');
			await expect(allMembers).toHaveText('ready', { timeout: 5_000 });
		}).toPass({ timeout: 120_000 });
	} finally {
		await guestBrowser.close();
		await context.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
