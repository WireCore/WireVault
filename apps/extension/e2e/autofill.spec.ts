import {
	chromium,
	expect,
	test,
	type BrowserContext,
	type Locator,
	type Page,
	type Worker,
} from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { assertE2eDatabase } from '../../web/e2e/database';
import {
	ADMIN,
	MASTER_PASSWORD,
	begin,
	newItem,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	submitCredentials,
	totp,
} from '../../web/e2e/helpers';

// What `evaluate` runs in the service worker has the `chrome` API.
declare const chrome: typeof browser;

// Needs the e2e build (`npm run build:e2e`), see connect.spec.ts; it grants
// `<all_urls>`, which a user grants with "Allow on all sites" in the popup.
const SERVER = 'http://localhost:8080';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');
const FIXTURES = resolve(import.meta.dirname, '../test/fixtures');

test.setTimeout(240_000);
// A missing overlay element fails its step, not the whole test's time.
test.use({ actionTimeout: 20_000 });

test.beforeEach(() => {
	assertE2eDatabase();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

// The fixture pages under every host name: Chromium resolves them all to
// this machine (`--host-resolver-rules`), the port tells them apart from the
// WireVault server.
async function serveFixtures() {
	const server: Server = createServer((req, res) => {
		const name = basename(new URL(req.url ?? '/', 'http://x').pathname);
		// No favicon: nothing in the console.
		if (!name.endsWith('.html')) return void res.writeHead(204).end();
		try {
			// eslint-disable-next-line security/detect-non-literal-fs-filename -- a basename inside the fixtures
			const page = readFileSync(join(FIXTURES, name));
			res.writeHead(200, { 'content-type': 'text/html' }).end(page);
		} catch {
			res.writeHead(404).end();
		}
	});
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return {
		port: (server.address() as AddressInfo).port,
		close: () => new Promise((done) => server.close(done)),
	};
}

type Frame = {
	url: string;
	forms: {
		kind: string;
		username?: string;
		password?: string;
		newPassword?: string;
	}[];
	answer:
		| { state: 'locked' }
		| {
				state: 'unlocked';
				candidates: {
					id: string;
					title: string;
					user: string;
					downgrade: boolean;
				}[];
		  }
		| null;
};

// What the autofill script found in each frame of the tab showing `url`, as
// the background asks it; null for a frame whose script is not there yet.
const frames = (worker: Worker, url: string) =>
	worker.evaluate(async (shown): Promise<(Frame | null)[]> => {
		const tab = (await chrome.tabs.query({})).find((t) => t.url === shown);
		if (tab?.id === undefined) return [];
		const tabId = tab.id;
		const all = await chrome.scripting.executeScript({
			target: { tabId, allFrames: true },
			func: () => location.href,
		});
		return Promise.all(
			all.map(({ frameId, result }) =>
				chrome.tabs
					.sendMessage(
						tabId,
						{ type: 'wirevault:forms' },
						{ frameId }
					)
					.then((r: Omit<Frame, 'url'>) => ({
						url: String(result),
						...r,
					}))
					.catch(() => null)
			)
		);
	}, url);

// The frames of `page` once every script answered, with the candidates'
// titles sorted.
async function settled(worker: Worker, page: Page, count = 1) {
	let last: Frame[] = [];
	await expect
		.poll(
			async () => {
				const found = await frames(worker, page.url());
				if (found.length !== count || found.includes(null))
					return false;
				last = found as Frame[];
				return last.every((f) => !f.forms.length || f.answer !== null);
			},
			{ timeout: 15_000 }
		)
		.toBe(true);
	return last;
}

const titles = (frame: Frame) =>
	frame.answer?.state === 'unlocked'
		? frame.answer.candidates.map((c) => c.title).sort()
		: frame.answer;

async function launch(dir: string) {
	const context = await chromium.launchPersistentContext(dir, {
		channel: 'chromium',
		baseURL: SERVER,
		args: [
			`--disable-extensions-except=${extensionPath}`,
			`--load-extension=${extensionPath}`,
			'--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost',
		],
	});
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent('serviceworker'));
	const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
	return { context, worker, popupUrl };
}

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
	await expect(popup.getByTestId('unlock-form')).toBeVisible();
	return popup;
}

async function login(
	page: Page,
	title: string,
	user: string,
	url: string,
	secret = ''
) {
	await newItem(page, 'login', title);
	await page.getByTestId('value-username').fill(user);
	await page.getByTestId('value-password').fill(`Secret-of-${user}-9`);
	await page.getByTestId('value-url').fill(url);
	if (secret) await page.getByTestId('value-totp').fill(secret);
	await save(page);
}

test('detects login forms and offers only the entries of the frame and its page', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const fixtures = await serveFixtures();
	const { context, worker, popupUrl } = await launch(dir);
	const at = (host: string, page: string) =>
		`http://${host}:${fixtures.port}/${page}`;
	try {
		const web = await context.newPage();
		await web.goto('/');
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		await login(web, 'Bank Ann', 'ann@bank.test', 'https://bank.example');
		await login(web, 'Bank Bob', 'bob@bank.test', 'bank.example/login');
		await login(web, 'Pages A', 'a@pages.test', 'https://a.github.io');
		await login(web, 'Ads', 'ads@ads.test', 'https://ads.test');
		await web.close();
		const popup = await connectExtension(context, popupUrl);

		// Locked: the form is found, the answer is "locked", and nothing
		// lands in the page's console (Review Focus 3).
		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		page.on('console', (m) => {
			if (m.type() === 'error') errors.push(m.text());
		});
		await page.goto(at('bank.example', 'login.html'));
		expect(await settled(worker, page)).toEqual([
			{
				url: at('bank.example', 'login.html'),
				forms: [{ kind: 'login', username: 'user', password: 'pass' }],
				answer: { state: 'locked' },
			},
		]);
		expect(errors).toEqual([]);

		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();

		// The bank's page (http here: every https entry is a downgrade).
		await page.reload();
		const [bank] = await settled(worker, page);
		expect(titles(bank)).toEqual(['Bank Ann', 'Bank Bob']);
		expect(bank.answer).toMatchObject({
			candidates: [{ downgrade: true }, { downgrade: true }],
		});
		for (const c of bank.answer?.state === 'unlocked'
			? bank.answer.candidates
			: [])
			expect(Object.keys(c).sort()).toEqual([
				'downgrade',
				'id',
				'title',
				'user',
			]);

		// Review Focus 1: lookalikes and other sites under a public suffix.
		for (const host of [
			'bank.example.evil.test',
			'bank-example.test',
			new URL('http://bаnk.example').hostname,
			'b.github.io',
		]) {
			await page.goto(at(host, 'login.html'));
			const [frame] = await settled(worker, page);
			expect(frame.forms, host).toHaveLength(1);
			expect(titles(frame), host).toEqual([]);
		}
		await page.goto(at('a.github.io', 'login.html'));
		expect(titles((await settled(worker, page))[0])).toEqual(['Pages A']);

		// Review Focus 2: a sign-in form in a foreign frame on the bank's
		// page gets nothing, not even the frame's own site's entry.
		await page.goto(at('bank.example', 'iframe.html'));
		const [top, ad] = await settled(worker, page, 2);
		expect(top).toMatchObject({ forms: [], answer: null });
		expect(ad.url).toBe(at('ads.test', 'login.html'));
		expect(ad.forms).toEqual([
			{ kind: 'login', username: 'user', password: 'pass' },
		]);
		expect(titles(ad)).toEqual([]);

		// Form shapes.
		const shapes: [string, Frame['forms']][] = [
			[
				'noform.html',
				[{ kind: 'login', username: 'mail', password: 'pw' }],
			],
			[
				'react.html',
				[{ kind: 'login', username: 'r-user', password: 'r-pass' }],
			],
			[
				'shadow.html',
				[{ kind: 'login', username: 'sh-user', password: 'sh-pass' }],
			],
			[
				'register.html',
				[{ kind: 'register', username: 'email', newPassword: 'new' }],
			],
			[
				'change.html',
				[{ kind: 'change', password: 'current', newPassword: 'next' }],
			],
			[
				'honeypot.html',
				[{ kind: 'login', username: 'user', password: 'pass' }],
			],
		];
		for (const [file, forms] of shapes) {
			await page.goto(at('bank.example', file));
			// react.html renders its form late.
			await expect
				.poll(async () => (await settled(worker, page))[0].forms, {
					message: file,
				})
				.toEqual(forms);
			expect(titles((await settled(worker, page))[0]), file).toEqual([
				'Bank Ann',
				'Bank Bob',
			]);
		}

		// Multi-step: the user name of the first step picks the entry of
		// the second.
		await page.goto(at('bank.example', 'step1.html'));
		expect((await settled(worker, page))[0].forms).toEqual([
			{ kind: 'username', username: 'identifier' },
		]);
		await page.locator('#identifier').fill('bob@bank.test');
		await page.locator('#identifier').press('Enter');
		await page.waitForURL(/step2\.html/);
		const [second] = await settled(worker, page);
		expect(second.forms).toEqual([{ kind: 'password', password: 'pass' }]);
		expect(titles(second)).toEqual(['Bank Bob']);
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await fixtures.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

const SECRET = 'JBSWY3DPEHPK3PXP';

// What the background's command handler sends for the shortcut: the
// browser's own key handling cannot be driven from a test.
const shortcut = (worker: Worker, url: string) =>
	worker.evaluate(async (shown) => {
		const tab = (await chrome.tabs.query({})).find((t) => t.url === shown);
		await chrome.tabs
			.sendMessage(tab?.id ?? -1, { type: 'wirevault:shortcut' })
			.catch(() => {});
	}, url);

// A fill request for `id` as the extension's script in each frame of the tab
// would send it, by frame host.
const forgedFill = (worker: Worker, url: string, id: string) =>
	worker.evaluate(
		async ([shown, item]) => {
			const tab = (await chrome.tabs.query({})).find(
				(t) => t.url === shown
			);
			const all = await chrome.scripting.executeScript({
				target: { tabId: tab?.id ?? -1, allFrames: true },
				func: async (wanted: string): Promise<[string, unknown]> => [
					location.hostname,
					await chrome.runtime.sendMessage({
						type: 'wirevault:fill',
						id: wanted,
					}),
				],
				args: [item],
			});
			return Object.fromEntries(all.map((r) => r.result as never));
		},
		[url, id]
	);

test('fills after a click or the shortcut, one-time codes too, never into foreign frames or hidden fields', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const fixtures = await serveFixtures();
	const { context, worker, popupUrl } = await launch(dir);
	const at = (host: string, page: string) =>
		`http://${host}:${fixtures.port}/${page}`;
	try {
		const web = await context.newPage();
		await web.goto('/');
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		await login(
			web,
			'Bank Ann',
			'ann@bank.test',
			'https://bank.example',
			SECRET
		);
		await login(web, 'Bank Bob', 'bob@bank.test', 'bank.example/login');
		await login(web, 'Pages A', 'a@pages.test', 'http://a.github.io');
		await login(web, 'Ads', 'ads@ads.test', 'https://ads.test');
		await web.close();
		const popup = await connectExtension(context, popupUrl);

		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		page.on('console', (m) => {
			if (m.type() === 'error') errors.push(m.text());
		});
		// The overlay's shadow root is open in the e2e build only.
		const menu = (id: string) =>
			page.locator(`wirevault-menu [data-testid="${id}"]`);
		const items = menu('menu-item');
		// The overlay ignores clicks in its first 300 ms (a page could lure
		// them).
		async function press(target: Locator) {
			await target.waitFor();
			await page.waitForTimeout(350);
			await target.click();
		}
		// Picks an entry; on this http page every https entry asks first.
		async function pick(title: string, confirm = true) {
			await press(items.filter({ hasText: title }));
			if (!confirm) return;
			await expect(menu('menu-downgrade')).toBeVisible();
			await press(menu('menu-confirm'));
		}
		// Moves the overlay into a wrapper the page styles, as a page script
		// could, or back (no style).
		const wrap = (style: string) =>
			page.evaluate((css) => {
				const host = document.querySelector('wirevault-menu')!;
				document.getElementById('wrap')?.remove();
				if (!css) return void document.body.append(host);
				const wrapper = document.createElement('div');
				wrapper.id = 'wrap';
				wrapper.setAttribute(
					'style',
					`position: fixed; inset: 0; ${css}`
				);
				document.body.append(wrapper);
				wrapper.append(host);
			}, style);

		// Locked: the icon in the field opens the toolbar popup to unlock,
		// the page gets nothing and no error (Review Focus 3); after
		// unlocking, the list appears without a reload. Playwright cannot
		// drive the toolbar popup: the popup tab unlocks instead.
		const popups = () =>
			worker.evaluate(
				async () =>
					(
						await chrome.runtime.getContexts({
							contextTypes: ['POPUP'],
						})
					).length
			);
		await page.goto(at('bank.example', 'login.html'));
		await page.locator('#user').click();
		expect(await popups()).toBe(0);
		await press(menu('menu-icon'));
		await expect.poll(popups).toBe(1);
		await expect(items).toHaveCount(0);
		expect(errors).toEqual([]);
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();
		await page.bringToFront();
		await expect(items).toHaveCount(2);
		await expect(items.filter({ hasText: 'Bank Ann' })).toContainText(
			'ann@bank.test'
		);
		// The list's search.
		await menu('menu-search').fill('bob');
		await expect(items).toHaveCount(1);
		await menu('menu-search').fill('');
		// From the keyboard in the field: Escape closes the list, arrow
		// down opens it on its first entry, arrows move between entries,
		// Escape there goes back to the field.
		const user = page.locator('#user');
		await user.press('Escape');
		await expect(items).toHaveCount(0);
		await user.press('ArrowDown');
		await expect(items).toHaveCount(2);
		await expect(items.first()).toBeFocused();
		await page.keyboard.press('ArrowDown');
		await expect(items.nth(1)).toBeFocused();
		await page.keyboard.press('Escape');
		await expect(items).toHaveCount(0);
		await expect(user).toBeFocused();
		await user.press('ArrowDown');
		await expect(items).toHaveCount(2);

		// A page cannot hide the overlay and lure clicks onto it: under a
		// transparent or clipped ancestor, entry and question refuse them;
		// back in plain view, the same clicks work.
		for (const style of ['opacity: 0', 'clip-path: inset(0)']) {
			await wrap(style);
			await press(items.filter({ hasText: 'Bank Ann' }));
			await expect(menu('menu-downgrade'), style).toHaveCount(0);
			await expect(menu('menu-refused'), style).toBeVisible();
		}
		// Nor by showing it only at the pointer press, or moving it under
		// the cursor just before the click: the overlay must have been in
		// plain view, unmoved, for 300 ms.
		const ann = items.filter({ hasText: 'Bank Ann' });
		await wrap('opacity: 0');
		await page.waitForTimeout(500);
		await page.evaluate(() =>
			addEventListener(
				'pointerdown',
				() => (document.getElementById('wrap')!.style.opacity = '1'),
				{ capture: true, once: true }
			)
		);
		await ann.click();
		await expect(menu('menu-downgrade'), 'revealed').toHaveCount(0);
		await wrap('');
		await page.waitForTimeout(400);
		const box = (await ann.boundingBox())!;
		await wrap('transform: translateY(400px)');
		await page.waitForTimeout(500);
		await page.evaluate(() =>
			addEventListener(
				'mousemove',
				() =>
					(document.getElementById('wrap')!.style.transform = 'none'),
				{ capture: true, once: true }
			)
		);
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(menu('menu-downgrade'), 'moved').toHaveCount(0);
		// Nor through a faint element in the page's own (closed) shadow root
		// that the overlay is slotted into.
		await wrap('');
		await page.evaluate(() => {
			const outer = document.createElement('div');
			outer.id = 'wrap';
			outer.attachShadow({ mode: 'closed' }).innerHTML =
				'<span style="opacity: 0.01"><slot></slot></span>';
			document.body.append(outer);
			outer.append(document.querySelector('wirevault-menu')!);
		});
		await press(ann);
		await expect(menu('menu-downgrade'), 'slotted').toHaveCount(0);
		await wrap('');
		// A filter on the whole page (a dark mode) is no lure: it changes
		// the page as much as the overlay.
		await page.evaluate(
			() => (document.body.style.filter = 'invert(1) hue-rotate(180deg)')
		);
		await press(ann);
		await expect(menu('menu-downgrade'), 'dark mode').toBeVisible();
		await page.evaluate(() => (document.body.style.filter = ''));

		// From the keyboard: Enter on the entry asks, Enter on the question
		// fills (but not while hidden).
		const enter = async (target: Locator) => {
			await target.focus();
			await page.waitForTimeout(350);
			await page.keyboard.press('Enter');
		};
		await enter(ann);
		await expect(menu('menu-downgrade')).toBeVisible();
		await wrap('opacity: 0');
		await press(menu('menu-confirm'));
		await page.waitForTimeout(500);
		await expect(page.locator('#user')).toHaveValue('');
		await wrap('');

		// A whole period for the code that lands in the clipboard.
		const left = 30_000 - (Date.now() % 30_000);
		if (left < 8_000) await page.waitForTimeout(left + 100);
		await enter(menu('menu-confirm'));
		await expect(page.locator('#user')).toHaveValue('ann@bank.test');
		await expect(page.locator('#pass')).toHaveValue(
			'Secret-of-ann@bank.test-9'
		);
		await expect(page.locator('#q')).toHaveValue('');
		// The entry's code is in the clipboard, which empties 30 s later.
		await expect(menu('menu-hint')).toBeVisible();
		// Read on a secure page (the fixtures are http).
		await context.grantPermissions(['clipboard-read'], { origin: SERVER });
		const reader = await context.newPage();
		await reader.goto('/health');
		expect(
			await reader.evaluate(() => navigator.clipboard.readText())
		).toBe(totp(SECRET));
		await reader.close();
		await page.bringToFront();
		expect(
			await worker.evaluate(() => chrome.alarms.get('clipboard'))
		).toBeTruthy();

		// A framework's input that only listens to `input` events.
		await page.goto(at('bank.example', 'react.html'));
		await page.locator('#r-user').click();
		await press(menu('menu-icon'));
		await pick('Bank Bob');
		await expect(page.locator('#r-user')).toHaveAttribute(
			'data-state',
			'bob@bank.test'
		);
		await expect(page.locator('#r-pass')).toHaveAttribute(
			'data-state',
			'Secret-of-bob@bank.test-9'
		);

		// Before a user name is remembered for the bank (multi-step below):
		// the shortcut fills the only entry right away (an http entry: no
		// question) and opens the list for several.
		await page.goto(at('a.github.io', 'login.html'));
		await settled(worker, page);
		await shortcut(worker, page.url());
		await expect(page.locator('#user')).toHaveValue('a@pages.test');
		await expect(page.locator('#pass')).toHaveValue(
			'Secret-of-a@pages.test-9'
		);
		await page.goto(at('bank.example', 'login.html'));
		await settled(worker, page);
		await shortcut(worker, page.url());
		await expect(items).toHaveCount(2);
		await expect(page.locator('#user')).toHaveValue('');

		// Without a focused field the shortcut takes the first form in the
		// window, not one below it; with none in the window it does nothing.
		await page.goto(at('a.github.io', 'fold.html'));
		await settled(worker, page);
		await shortcut(worker, page.url());
		await expect(page.locator('#user')).toHaveValue('a@pages.test');
		await expect(page.locator('#user-below')).toHaveValue('');
		await page.goto(at('bank.example', 'fold.html?only'));
		await settled(worker, page);
		await shortcut(worker, page.url());
		await page.waitForTimeout(1000);
		await expect(menu('menu-icon')).toHaveCount(0);
		await expect(page.locator('#user-below')).toHaveValue('');

		// Review Focus 1: a lookalike gets nothing, not by the shortcut either.
		await page.goto(at('bank.example.evil.test', 'login.html'));
		await settled(worker, page);
		await shortcut(worker, page.url());
		await expect(menu('menu-empty')).toBeVisible();
		await expect(page.locator('#user')).toHaveValue('');

		// Multi-step: the user name, then on the next page only that entry.
		await page.goto(at('bank.example', 'step1.html'));
		await page.locator('#identifier').click();
		await press(menu('menu-icon'));
		await pick('Bank Bob');
		await expect(page.locator('#identifier')).toHaveValue('bob@bank.test');
		await expect(page.locator('#hidden-pass')).toHaveValue('');
		await page.locator('#identifier').press('Enter');
		await page.waitForURL(/step2\.html/);
		await page.locator('#pass').click();
		await press(menu('menu-icon'));
		await expect(items).toHaveText([/Bank Bob/]);
		await pick('Bank Bob');
		await expect(page.locator('#pass')).toHaveValue(
			'Secret-of-bob@bank.test-9'
		);

		// A code field: the entries with a code, and the code goes in.
		await page.goto(at('bank.example', 'code.html'));
		await page.locator('#otp').click();
		await press(menu('menu-icon'));
		await expect(items).toHaveText([/Bank Ann/]);
		const before = 30_000 - (Date.now() % 30_000);
		if (before < 8_000) await page.waitForTimeout(before + 100);
		await pick('Bank Ann');
		await expect(page.locator('#otp')).toHaveValue(totp(SECRET));

		// Review Focus 2: invisible decoys next to the real fields stay empty,
		// also those only the fill-time check sees (far right, clipped).
		await page.goto(at('bank.example', 'honeypot.html'));
		await page.locator('#user').click();
		await press(menu('menu-icon'));
		await pick('Bank Bob');
		await expect(page.locator('#user')).toHaveValue('bob@bank.test');
		await expect(page.locator('#pass')).toHaveValue(
			'Secret-of-bob@bank.test-9'
		);
		for (const trap of await page.locator('[id^="trap-"]').all())
			await expect(trap).toHaveValue('');
		await page.goto(at('bank.example', 'decoy.html'));
		await page.locator('#user').click();
		await press(menu('menu-icon'));
		await pick('Bank Bob');
		await expect(page.locator('#user')).toHaveValue('bob@bank.test');
		await page.locator('#pass').click();
		await press(menu('menu-icon'));
		await pick('Bank Bob');
		await expect(page.locator('#pass')).toHaveValue(
			'Secret-of-bob@bank.test-9'
		);
		await expect(page.locator('#trap-right')).toHaveValue('');
		await expect(page.locator('#trap-clip')).toHaveValue('');

		// Review Focus 2: the foreign frame on the bank's page is offered
		// nothing and filled with nothing, even when its script asks for the
		// frame's own site's entry; on that site's own page it would.
		await page.goto(at('ads.test', 'login.html'));
		const [own] = await settled(worker, page);
		const ads =
			own.answer?.state === 'unlocked' ? own.answer.candidates[0].id : '';
		expect(ads).not.toBe('');
		expect(await forgedFill(worker, page.url(), ads)).toEqual({
			'ads.test': {
				user: 'ads@ads.test',
				password: 'Secret-of-ads@ads.test-9',
				hasCode: false,
			},
		});
		await page.goto(at('bank.example', 'iframe.html'));
		await settled(worker, page, 2);
		expect(await forgedFill(worker, page.url(), ads)).toEqual({
			'bank.example': {},
			'ads.test': {},
		});
		// The spike's passkey relay (localhost, webauthn.io) passes only
		// passkey requests: a page there reaches no autofill route.
		await page.goto(`http://localhost:${fixtures.port}/login.html`);
		await settled(worker, page);
		expect(
			await page.evaluate(async (id) => {
				const got: unknown[] = [];
				addEventListener('message', (e: MessageEvent) => {
					const data = e.data as {
						source?: string;
						response?: unknown;
					};
					if (data?.source === 'wirevault-passkey-reply')
						got.push(data.response ?? null);
				});
				for (const request of [
					{ type: 'wirevault:candidates' },
					{ type: 'wirevault:fill', id },
					{ type: 'wirevault:fill', id, code: true },
					{ type: 'wirevault:unlock' },
					{ type: 'wirevault:menu' },
				])
					postMessage(
						{ source: 'wirevault-passkey', id: 1, request },
						location.origin
					);
				await new Promise((done) => setTimeout(done, 1500));
				return got;
			}, ads)
		).toEqual([]);

		// No icon in the foreign frame: nothing would be offered there.
		await page.goto(at('bank.example', 'iframe.html'));
		await settled(worker, page, 2);
		const frame = page.frameLocator('#frame');
		await frame.locator('#user').click();
		await page.waitForTimeout(1000);
		await expect(
			frame.locator('wirevault-menu [data-testid="menu-icon"]')
		).toHaveCount(0);
		await expect(frame.locator('#user')).toHaveValue('');
		await expect(frame.locator('#pass')).toHaveValue('');
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await fixtures.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test('offers to save and update logins after sign-in, never for foreign frames, and writes only after a click', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const fixtures = await serveFixtures();
	const { context, worker, popupUrl } = await launch(dir);
	const at = (host: string, page: string) =>
		`http://${host}:${fixtures.port}/${page}`;
	const local = `http://localhost:${fixtures.port}`;
	try {
		const web = await context.newPage();
		await web.goto('/');
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		// http like the fixture pages: from an http page an https entry is
		// never updated.
		await login(web, 'Bank Ann', 'ann@bank.test', 'http://bank.example');
		// Created before the extension connects (Task 8 regression).
		await login(web, 'Local', 'local@test', local);
		const popup = await connectExtension(context, popupUrl);
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();

		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const dialog = (id = 'save-dialog') =>
			page.locator(`wirevault-menu [data-testid="${id}"]`);
		async function press(id: string) {
			await dialog(id).waitFor();
			await page.waitForTimeout(350);
			await dialog(id).click();
		}
		// Signs in on the fixture page; the form loads the page again.
		async function signIn(host: string, user: string, password: string) {
			await page.goto(at(host, 'login.html'));
			await page.locator('#user').fill(user);
			await page.locator('#pass').fill(password);
			await page.locator('#pass').press('Enter');
			await page.waitForURL(/login\.html\?/);
		}
		// No question: the page's script has answered, and a while later
		// still none.
		async function noQuestion() {
			await settled(worker, page, page.frames().length);
			await page.waitForTimeout(1500);
			await expect(dialog()).toHaveCount(0);
		}

		// The entry made before connecting is offered on its localhost page.
		await page.goto(`${local}/login.html`);
		expect(titles((await settled(worker, page))[0])).toEqual(['Local']);

		// A new login: the question shows host and user, never the password;
		// saving waits for the click, then the entry is offered at once.
		await signIn('shop.test', 'cy@shop.test', 'Shop-pw-1');
		await expect(dialog()).toBeVisible();
		await expect(dialog('save-host')).toHaveText('shop.test');
		await expect(dialog('save-user')).toHaveText('cy@shop.test');
		await expect(dialog()).not.toContainText('Shop-pw-1');
		await page.waitForTimeout(1000);
		await page.goto(at('shop.test', 'login.html'));
		expect(titles((await settled(worker, page))[0])).toEqual([]);
		// Still asked within 2 minutes; a page's own click saves nothing.
		await expect(dialog()).toBeVisible();
		await page.waitForTimeout(350);
		await dialog('save-confirm').dispatchEvent('click');
		await page.waitForTimeout(500);
		await expect(dialog()).toBeVisible();
		await press('save-confirm');
		await expect(dialog()).toHaveCount(0);
		await page.reload();
		expect(titles((await settled(worker, page))[0])).toEqual(['shop.test']);

		// A page script that fills a guess and sends the form gets no
		// question either way (no oracle): nothing typed, nothing kept.
		await page.goto(at('bank.example', 'login.html'));
		await settled(worker, page);
		await page.evaluate(() => {
			const set = (id: string, value: string) => {
				const field = document.getElementById(id) as HTMLInputElement;
				field.value = value;
				field.dispatchEvent(new Event('input', { bubbles: true }));
			};
			set('user', 'ann@bank.test');
			set('pass', 'Guess-1');
			document.querySelector('form')!.requestSubmit();
		});
		await page.waitForURL(/login\.html\?/);
		await noQuestion();

		// The password the entry has: no question.
		await signIn(
			'bank.example',
			'ann@bank.test',
			'Secret-of-ann@bank.test-9'
		);
		await noQuestion();

		// A new password: update, after the entry changed in the web app
		// meanwhile (409): read again and asked again.
		await signIn('bank.example', 'ann@bank.test', 'New-ann-2');
		await expect(dialog()).toBeVisible();
		await expect(dialog()).toHaveAttribute(
			'aria-label',
			'Update the password?'
		);
		await begin(web);
		await row(web, 'Bank Ann').click();
		await web.getByTestId('edit').click();
		await web.getByTestId('value-password').fill('Web-ann-3');
		await save(web);
		await page.bringToFront();
		await press('save-confirm');
		await expect(dialog('save-changed')).toBeVisible();
		await press('save-confirm');
		await expect(dialog()).toHaveCount(0);
		await signIn('bank.example', 'ann@bank.test', 'New-ann-2');
		await noQuestion();
		// The version the update replaced is in the history.
		await begin(web);
		await row(web, 'Bank Ann').click();
		await web.getByTestId('history').click();
		await expect(
			web.locator('[data-testid="history-version"][data-revision="2"]')
		).toBeVisible();
		await page.bringToFront();

		// "Never for this site".
		await signIn('never.test', 'dee@never.test', 'Never-1');
		await press('save-never');
		await expect(dialog()).toHaveCount(0);
		await signIn('never.test', 'eve@never.test', 'Never-2');
		await noQuestion();

		// A foreign frame on the bank's page: no question.
		await page.goto(at('bank.example', 'iframe.html'));
		await settled(worker, page, 2);
		const frame = page.frameLocator('#frame');
		await frame.locator('#user').fill('ads@ads.test');
		await frame.locator('#pass').fill('Ads-pw-1');
		await frame.locator('#pass').press('Enter');
		await expect
			.poll(() => page.frames()[1]?.url())
			.toMatch(/login\.html\?/);
		// The top page asks when it loads: the background refuses.
		await page.reload();
		await noQuestion();
		await expect(
			frame.locator('wirevault-menu [data-testid="save-dialog"]')
		).toHaveCount(0);

		// WireCloud suspended the area (the server's answer, simulated in the
		// service worker): said in the question, nothing written.
		await worker.evaluate(() => {
			const real = globalThis.fetch;
			globalThis.fetch = (input, init) =>
				(init?.method ?? 'GET') === 'GET'
					? real(input, init)
					: Promise.resolve(
							new Response(
								JSON.stringify({
									code: 'WC-SUS',
									details: { scope: 'org' },
								}),
								{
									status: 409,
									headers: {
										'content-type': 'application/json',
									},
								}
							)
						);
		});
		await signIn('sus.test', 'fay@sus.test', 'Sus-pw-1');
		await press('save-confirm');
		await expect(dialog('save-error')).toHaveText(
			'WireCloud has suspended this organisation: you can read and export, but not change anything.'
		);
		await page.reload();
		expect(titles((await settled(worker, page))[0])).toEqual([]);
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await fixtures.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test('generates passwords in registration and change forms and offers exactly them for saving', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const fixtures = await serveFixtures();
	const launched = await launch(dir);
	const { context, popupUrl } = launched;
	let { worker } = launched;
	const at = (host: string, page: string) =>
		`http://${host}:${fixtures.port}/${page}`;
	try {
		const web = await context.newPage();
		await web.goto('/');
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		await login(web, 'Bank Ann', 'ann@bank.test', 'http://bank.example');
		await web.close();
		const popup = await connectExtension(context, popupUrl);
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();

		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const menu = (id: string) =>
			page.locator(`wirevault-menu [data-testid="${id}"]`);
		// The overlay ignores clicks in its first 300 ms.
		async function press(target: Locator) {
			await target.waitFor();
			await page.waitForTimeout(350);
			await target.click();
		}
		async function generate(field: string) {
			await page.locator(field).click();
			await press(menu('menu-icon'));
			await press(menu('menu-generate'));
			// Filled once the background answered.
			await expect(page.locator(field)).toHaveValue(/^.{20}$/);
		}
		// Sends the form with Enter in `field`; the form loads the page.
		async function send(field: string) {
			await Promise.all([
				page.waitForEvent('load'),
				page.locator(field).press('Enter'),
			]);
		}
		// What the entry `title` fills into the sign-in form of `host`.
		async function stored(host: string, title: string) {
			await page.goto(at(host, 'login.html'));
			await settled(worker, page);
			await page.locator('#user').click();
			await press(menu('menu-icon'));
			await press(menu('menu-item').filter({ hasText: title }));
			return page.locator('#pass');
		}
		async function noQuestion() {
			await settled(worker, page);
			await page.waitForTimeout(1500);
			await expect(menu('save-dialog')).toHaveCount(0);
		}

		// Registration: the generator fills both fields with the same 20
		// characters; after sending, the question saves exactly that.
		await page.goto(at('shop.test', 'register.html'));
		await settled(worker, page);
		await page.locator('#email').fill('cy@shop.test');
		await generate('#repeat');
		const made = await page.locator('#new').inputValue();
		expect(made).toHaveLength(20);
		await expect(page.locator('#repeat')).toHaveValue(made);
		await send('#repeat');
		await expect(menu('save-dialog')).toHaveAttribute(
			'aria-label',
			'Save this login?'
		);
		await expect(menu('save-user')).toHaveText('cy@shop.test');
		await press(menu('save-confirm'));
		await expect(menu('save-dialog')).toHaveCount(0);
		await expect(await stored('shop.test', 'shop.test')).toHaveValue(made);

		// The page changes the generated password before sending: not
		// taken as generated, no question.
		await page.goto(at('fake.test', 'register.html'));
		await settled(worker, page);
		await page.locator('#email').fill('dee@fake.test');
		await generate('#new');
		await expect(page.locator('#new')).not.toHaveValue('');
		await page.evaluate(() => {
			for (const id of ['new', 'repeat']) {
				const field = document.getElementById(id) as HTMLInputElement;
				field.value = 'Page-chosen-1';
				field.dispatchEvent(new Event('input', { bubbles: true }));
			}
		});
		await send('#repeat');
		await noQuestion();

		// Change form: only the new fields; the site's only entry (no user
		// field) is updated with the generated password.
		await page.goto(at('shop.test', 'change.html'));
		await settled(worker, page);
		await generate('#next');
		const next = await page.locator('#next').inputValue();
		expect(next).toHaveLength(20);
		expect(next).not.toBe(made);
		await expect(page.locator('#confirm')).toHaveValue(next);
		await expect(page.locator('#current')).toHaveValue('');
		await page.locator('#current').fill(made);
		await send('#confirm');
		await expect(menu('save-dialog')).toHaveAttribute(
			'aria-label',
			'Update the password?'
		);
		await expect(menu('save-user')).toHaveText('cy@shop.test');
		await press(menu('save-confirm'));
		await expect(menu('save-dialog')).toHaveCount(0);
		await expect(await stored('shop.test', 'shop.test')).toHaveValue(next);

		// Change form, new password typed by hand: the entry is updated,
		// the current password is never saved.
		await page.goto(at('bank.example', 'change.html'));
		await settled(worker, page);
		await page.locator('#current').fill('Secret-of-ann@bank.test-9');
		await page.locator('#next').fill('Typed-new-2');
		await page.locator('#confirm').fill('Typed-new-2');
		await send('#confirm');
		await expect(menu('save-dialog')).toHaveAttribute(
			'aria-label',
			'Update the password?'
		);
		await expect(menu('save-user')).toHaveText('ann@bank.test');
		await press(menu('save-confirm'));
		await expect(menu('save-dialog')).toHaveCount(0);
		await expect(await stored('bank.example', 'Bank Ann')).toHaveValue(
			'Typed-new-2'
		);

		// "Never for this site" shows in the popup's settings and can be
		// taken off again.
		await page.goto(at('never.test', 'register.html'));
		await settled(worker, page);
		await page.locator('#email').fill('eve@never.test');
		await generate('#new');
		await send('#repeat');
		await press(menu('save-never'));
		await expect(menu('save-dialog')).toHaveCount(0);
		await popup.reload();
		await expect(popup.getByTestId('never-host')).toHaveText([
			'never.test',
		]);
		await popup.getByRole('button', { name: 'Remove never.test' }).click();
		await expect(popup.getByTestId('never-host')).toHaveCount(0);
		await page.bringToFront();
		await page.goto(at('never.test', 'register.html'));
		await settled(worker, page);
		await page.locator('#email').fill('eve@never.test');
		await generate('#new');
		await send('#repeat');
		await expect(menu('save-dialog')).toBeVisible();

		// The browser stops the service worker right before the form is
		// sent (as Chrome does after about 30 s without events): the
		// leaving page's message is lost, but what the page sent after the
		// typing paused or the generator filled reaches the question.
		async function stopWorker() {
			// The capture goes out 300 ms after the last typing or fill.
			await page.waitForTimeout(800);
			const cdp = await context.newCDPSession(popup);
			await cdp.send('ServiceWorker.enable');
			await cdp.send('ServiceWorker.stopAllWorkers');
			await cdp.detach();
		}
		for (const how of ['typed', 'generated']) {
			const host = `${how}.test`;
			await page.goto(at(host, 'register.html'));
			await settled(worker, page);
			await page.locator('#email').fill(`fay@${host}`);
			if (how === 'typed') {
				await page.locator('#new').fill('Typed-later-3');
				await page.locator('#repeat').fill('Typed-later-3');
			} else await generate('#new');
			const value = await page.locator('#new').inputValue();
			await stopWorker();
			await send('#repeat');
			await expect(menu('save-user')).toHaveText(`fay@${host}`);
			await press(menu('save-confirm'));
			await expect(menu('save-dialog')).toHaveCount(0);
			worker = context.serviceWorkers().at(-1)!;
			await expect(await stored(host, host)).toHaveValue(value);
		}
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await fixtures.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
