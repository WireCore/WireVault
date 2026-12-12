import {
	chromium,
	expect,
	test,
	type BrowserContext,
	type Page,
} from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { assertE2eDatabase } from '../../web/e2e/database';
import {
	ADMIN,
	MASTER_PASSWORD,
	begin,
	readCodesAndContinue,
	row,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';

// What `evaluate` runs in the service worker has the `chrome` API.
declare const chrome: typeof browser;

// Needs the e2e build (`npm run build:e2e`, see connect.spec.ts): it grants
// `<all_urls>`, which registers the passkey scripts on every page.
const SERVER = 'http://localhost:8080';
const RP = 'http://localhost:5174/';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');
const FIXTURES = resolve(import.meta.dirname, '../test/fixtures');

test.setTimeout(240_000);
test.use({ actionTimeout: 20_000 });

test.beforeEach(() => {
	assertE2eDatabase();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

// The fixture pages under any host name (`--host-resolver-rules`).
async function serveFixtures() {
	const server = createServer((req, res) => {
		const name = basename(new URL(req.url ?? '/', 'http://x').pathname);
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

// A new account, the extension connected and unlocked; `secure`: origins
// Chromium treats as secure (WebAuthn exists only there).
async function ready(dir: string, secure: string[] = []) {
	const context = await chromium.launchPersistentContext(dir, {
		channel: 'chromium',
		baseURL: SERVER,
		args: [
			`--disable-extensions-except=${extensionPath}`,
			`--load-extension=${extensionPath}`,
			'--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost',
			...(secure.length
				? [
						`--unsafely-treat-insecure-origin-as-secure=${secure.join(',')}`,
					]
				: []),
		],
	});
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent('serviceworker'));
	const web = await context.newPage();
	await web.goto('/');
	await submitCredentials(web, ADMIN, 'Create account');
	await setMasterPassword(web, MASTER_PASSWORD);
	await readCodesAndContinue(web);
	const popup = await context.newPage();
	await popup.goto(
		`chrome-extension://${new URL(worker.url()).host}/popup.html`
	);
	await popup.getByLabel('Server address').fill(SERVER);
	const [tab] = await Promise.all([
		context.waitForEvent('page'),
		popup.getByRole('button', { name: 'Connect', exact: true }).click(),
	]);
	await tab.getByTestId('connect-extension').click();
	await expect(tab.getByTestId('connect-done')).toBeVisible();
	await tab.close();
	await popup.reload();
	await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
	await popup.getByRole('button', { name: 'Unlock' }).click();
	await expect(popup.getByTestId('vault')).toBeVisible();
	return { context, worker, web, popup };
}

// The browser's own authenticator (CDP): it answers whatever the extension
// hands to the browser, so its credentials show what went there.
async function browserAuthenticator(context: BrowserContext, page: Page) {
	const cdp = await context.newCDPSession(page);
	await cdp.send('WebAuthn.enable');
	const { authenticatorId } = await cdp.send(
		'WebAuthn.addVirtualAuthenticator',
		{
			options: {
				protocol: 'ctap2',
				transport: 'internal',
				hasResidentKey: true,
				hasUserVerification: true,
				isUserVerified: true,
				automaticPresenceSimulation: true,
			},
		}
	);
	return async () =>
		(await cdp.send('WebAuthn.getCredentials', { authenticatorId }))
			.credentials.length;
}

const overlay = (page: Page, id = 'passkey-dialog') =>
	page.locator(`wirevault-menu [data-testid="${id}"]`);
// A user's click: after the click gate's 300 ms.
async function press(page: Page, id: string) {
	await overlay(page, id).waitFor();
	await page.waitForTimeout(350);
	await overlay(page, id).click();
}

test('saves a passkey in the vault and signs in with it; declined or locked goes to the browser', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const { context, worker, web, popup } = await ready(dir);
	try {
		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const inBrowser = await browserAuthenticator(context, page);
		await page.goto(RP);
		const status = page.getByTestId('rp-status');

		// Register: the question, saved only after the click, into a new
		// entry (nothing fits the page yet).
		await page.getByRole('button', { name: 'Register' }).click();
		await expect(overlay(page)).toHaveAttribute(
			'aria-label',
			'Save the passkey in WireVault?'
		);
		await expect(overlay(page, 'passkey-target')).toHaveValue('new');
		await overlay(page, 'passkey-confirm').dispatchEvent('click');
		await page.waitForTimeout(500);
		await expect(status).toHaveText('idle');
		await press(page, 'passkey-confirm');
		await expect(status).toHaveText('registered');
		await expect(overlay(page)).toHaveCount(0);

		// Sign in twice: counter 0 both times (no counter, which the RP
		// accepts), nothing written back.
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(overlay(page)).toHaveAttribute(
			'aria-label',
			'Sign in as alice?'
		);
		await press(page, 'passkey-confirm');
		await expect(status).toHaveText('signed in');
		await expect(status).toHaveAttribute('data-counter', '0');
		await status.evaluate((el) => (el.textContent = 'idle'));
		await page.getByRole('button', { name: 'Sign in' }).click();
		await press(page, 'passkey-confirm');
		await expect(status).toHaveText('signed in');
		await expect(status).toHaveAttribute('data-counter', '0');
		expect(await inBrowser()).toBe(0);

		// In the vault (the web app shows it, never its key), unchanged by
		// the sign-ins: no older version in its history. Not in
		// storage.local.
		await begin(web);
		await row(web, 'localhost').click();
		await expect(web.getByText('Website: localhost')).toBeVisible();
		await web.getByTestId('history').click();
		await expect(
			web.getByText('There are no older versions.')
		).toBeVisible();
		await expect(web.getByTestId('history-version')).toHaveCount(0);
		await web.keyboard.press('Escape');
		const local = JSON.stringify(
			await worker.evaluate(() => chrome.storage.local.get(null))
		);
		expect(local).not.toContain('privateKey');
		expect(local).not.toContain('passkeys');

		// Declined: the browser's authenticator answers.
		await page.bringToFront();
		await page.getByRole('button', { name: 'Register' }).click();
		await overlay(page, 'passkey-browser').click();
		await expect(status).toHaveText('registered');
		expect(await inBrowser()).toBe(1);

		// Locked: no question, the browser answers.
		await popup.bringToFront();
		await popup.getByTestId('lock').click();
		await expect(popup.getByTestId('unlock-form')).toBeVisible();
		await page.bringToFront();
		await status.evaluate((el) => (el.textContent = 'idle'));
		await page.getByRole('button', { name: 'Register' }).click();
		await expect(status).toHaveText('registered');
		expect(await inBrowser()).toBe(2);
		await expect(overlay(page)).toHaveCount(0);
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test('hands a foreign rpId to the browser without signing, refuses an excluded credential only after a click, and an aborted call', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const fixtures = await serveFixtures();
	const at = (host: string) => `http://${host}:${fixtures.port}`;
	const { context } = await ready(dir, [at('bank.example'), at('evil.test')]);
	try {
		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const inBrowser = await browserAuthenticator(context, page);
		// The call's credential (toJSON) or its error's name.
		const call = (kind: 'create' | 'get', extra: object = {}) =>
			page.evaluate(
				async ([kind, extra]) => {
					const bytes = (n: number) =>
						crypto.getRandomValues(new Uint8Array(n));
					const publicKey =
						kind === 'create'
							? {
									rp: { id: 'bank.example', name: 'Bank' },
									user: {
										id: bytes(16),
										name: 'ann@bank.example',
										displayName: 'Ann',
									},
									challenge: bytes(32),
									pubKeyCredParams: [
										{
											type: 'public-key' as const,
											alg: -7,
										},
									],
									...extra,
								}
							: {
									rpId: 'bank.example',
									challenge: bytes(32),
									...extra,
								};
					try {
						const options = {
							publicKey,
						} as CredentialCreationOptions &
							CredentialRequestOptions;
						const credential = (await (kind === 'create'
							? navigator.credentials.create(options)
							: navigator.credentials.get(
									options
								))) as PublicKeyCredential;
						return credential.toJSON() as {
							id: string;
							response: { signature?: string };
						};
					} catch (e) {
						return (e as DOMException).name;
					}
				},
				[kind, extra] as const
			);

		// Saved on the bank's page.
		await page.goto(`${at('bank.example')}/noform.html`);
		const made = call('create');
		await press(page, 'passkey-confirm');
		const credential = await made;
		expect(credential).toEqual(
			expect.objectContaining({
				type: 'public-key',
				response: expect.objectContaining({ publicKeyAlgorithm: -7 }),
			})
		);
		const id = (credential as { id: string }).id;

		// excludeCredentials: it is in the vault already. No answer before
		// the user's click (a page could probe silently), a page's own click
		// does not count; then InvalidStateError.
		const excluded = (id: string) =>
			page.evaluate((id) => {
				const bytes = (n: number) =>
					crypto.getRandomValues(new Uint8Array(n));
				const raw = Uint8Array.from(
					atob(id.replaceAll('-', '+').replaceAll('_', '/')),
					(c) => c.charCodeAt(0)
				);
				const w = window as unknown as { answer?: string };
				w.answer = undefined;
				void navigator.credentials
					.create({
						publicKey: {
							rp: { id: 'bank.example', name: 'Bank' },
							user: {
								id: bytes(16),
								name: 'x',
								displayName: 'x',
							},
							challenge: bytes(32),
							pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
							excludeCredentials: [
								{ type: 'public-key', id: raw },
							],
						},
					})
					.then(
						() => (w.answer = 'created'),
						(e: DOMException) => (w.answer = e.name)
					);
			}, id);
		const answer = () =>
			page.evaluate(
				() => (window as unknown as { answer?: string }).answer ?? null
			);
		await excluded(id);
		await expect(overlay(page)).toHaveAttribute(
			'aria-label',
			'A passkey for this site is already saved in WireVault.'
		);
		await page.waitForTimeout(500);
		expect(await answer()).toBeNull();
		await overlay(page, 'passkey-confirm').dispatchEvent('click');
		await page.waitForTimeout(500);
		expect(await answer()).toBeNull();
		await press(page, 'passkey-confirm');
		await expect.poll(answer).toBe('InvalidStateError');
		await expect(overlay(page)).toHaveCount(0);
		// Declined: the browser's own authenticator answers, as for a
		// declined question without a match.
		await excluded(id);
		await overlay(page, 'passkey-browser').click();
		await expect.poll(answer).toBe('created');
		expect(await inBrowser()).toBe(1);

		// Aborted while asking, and before.
		const aborted = page.evaluate(async () => {
			const controller = new AbortController();
			(window as unknown as { stop: () => void }).stop = () =>
				controller.abort();
			try {
				await navigator.credentials.get({
					publicKey: {
						rpId: 'bank.example',
						challenge: new Uint8Array(32),
					},
					signal: controller.signal,
				});
				return 'signed';
			} catch (e) {
				return (e as DOMException).name;
			}
		});
		await expect(overlay(page)).toBeVisible();
		await page.evaluate(() =>
			(window as unknown as { stop: () => void }).stop()
		);
		expect(await aborted).toBe('AbortError');
		await expect(overlay(page)).toHaveCount(0);
		expect(
			await page.evaluate(async () => {
				try {
					await navigator.credentials.get({
						publicKey: { challenge: new Uint8Array(32) },
						signal: AbortSignal.abort(),
					});
					return 'signed';
				} catch (e) {
					return (e as DOMException).name;
				}
			})
		).toBe('AbortError');

		// The passkey signs on its own site.
		const signed = call('get');
		await expect(overlay(page)).toHaveAttribute(
			'aria-label',
			'Sign in as ann@bank.example?'
		);
		await press(page, 'passkey-confirm');
		expect(await signed).toEqual(
			expect.objectContaining({
				id,
				response: expect.objectContaining({
					signature: expect.any(String),
				}),
			})
		);

		// Review Focus 4: the bank's page in a frame of evil.test in the
		// bank's page. The frame and the top page agree, but the frame
		// between them is foreign: no question, the browser answers (and
		// refuses: no permissions policy lets the frame use WebAuthn).
		const inner = `${at('bank.example')}/noform.html`;
		const middle = `${at('evil.test')}/chain.html?next=${encodeURIComponent(inner)}`;
		await page.goto(
			`${at('bank.example')}/chain.html?next=${encodeURIComponent(middle)}`
		);
		await expect
			.poll(() => page.frames().map((f) => f.url()))
			.toContain(inner);
		const nested = page.frames().find((f) => f.url() === inner)!;
		const nestedCall = nested
			.evaluate(async () => {
				try {
					const credential = (await navigator.credentials.get({
						publicKey: {
							rpId: 'bank.example',
							challenge: new Uint8Array(32),
						},
					})) as PublicKeyCredential;
					return credential.id;
				} catch (e) {
					return (e as DOMException).name;
				}
			})
			.catch(() => 'closed');
		// A question would wait for the user (5 minutes).
		expect(
			await Promise.race([
				nestedCall,
				page.waitForTimeout(5000).then(() => 'asked'),
			])
		).toBe('NotAllowedError');
		await expect(
			nested.locator('wirevault-menu [data-testid="passkey-dialog"]')
		).toHaveCount(0);

		// Review Focus 5: evil.test asks for bank.example: no question,
		// nothing signed by WireVault; the browser answers by its own rpId
		// checks and refuses too (its authenticator makes nothing). A
		// message that claims the bank's origin changes nothing (the
		// background takes it from the browser).
		await page.goto(`${at('evil.test')}/noform.html`);
		expect(await call('get')).toBe('SecurityError');
		expect(await call('create')).toBe('SecurityError');
		expect(await inBrowser()).toBe(1);
		const forged = await page.evaluate(
			(origin) =>
				new Promise((done) => {
					addEventListener('message', (e: MessageEvent) => {
						const d = e.data as { source?: string; id?: number };
						if (
							d?.source === 'wirevault-passkey-reply' &&
							d.id === 1e9
						)
							done((e.data as { response: unknown }).response);
					});
					postMessage(
						{
							source: 'wirevault-passkey',
							id: 1e9,
							request: {
								type: 'get',
								rpId: 'bank.example',
								origin,
								challenge: 'AAAAAAAAAAAAAAAAAAAAAA',
								allow: [],
							},
						},
						'/'
					);
				}),
			at('bank.example')
		);
		expect(forged).toEqual({ browser: true });
		await page.waitForTimeout(500);
		await expect(overlay(page)).toHaveCount(0);
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await fixtures.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
