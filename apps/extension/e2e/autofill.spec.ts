import {
	chromium,
	expect,
	test,
	type BrowserContext,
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
	newItem,
	readCodesAndContinue,
	save,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';

// What `evaluate` runs in the service worker has the `chrome` API.
declare const chrome: typeof browser;

// Needs the e2e build (`npm run build:e2e`), see connect.spec.ts; it grants
// `<all_urls>`, which a user grants on the first fill.
const SERVER = 'http://localhost:8080';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');
const FIXTURES = resolve(import.meta.dirname, '../test/fixtures');

test.setTimeout(240_000);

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

async function login(page: Page, title: string, user: string, url: string) {
	await newItem(page, 'login', title);
	await page.getByTestId('value-username').fill(user);
	await page.getByTestId('value-password').fill(`Secret-of-${user}-9`);
	await page.getByTestId('value-url').fill(url);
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
