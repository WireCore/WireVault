import { chromium, expect, test, type Locator } from '@playwright/test';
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
	newItem,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';

// The whole way through in one browser, as a user goes it: connect through
// the web app, unlock, fill, save, generate, a passkey, lock. The single
// steps and their refusals are in the other specs. Needs the e2e build
// (`npm run build:e2e`, see connect.spec.ts).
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

test('connects, unlocks, fills, saves, generates, uses a passkey and locks', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	// The fixture pages under every host name (`--host-resolver-rules`).
	const fixtures = createServer((req, res) => {
		const name = basename(new URL(req.url ?? '/', 'http://x').pathname);
		if (!name.endsWith('.html')) return void res.writeHead(204).end();
		// eslint-disable-next-line security/detect-non-literal-fs-filename -- a basename inside the fixtures
		const page = readFileSync(join(FIXTURES, name));
		res.writeHead(200, { 'content-type': 'text/html' }).end(page);
	});
	await new Promise<void>((done) => fixtures.listen(0, '127.0.0.1', done));
	const port = (fixtures.address() as AddressInfo).port;
	const at = (host: string, page: string) => `http://${host}:${port}/${page}`;
	const context = await chromium.launchPersistentContext(dir, {
		channel: 'chromium',
		baseURL: SERVER,
		args: [
			`--disable-extensions-except=${extensionPath}`,
			`--load-extension=${extensionPath}`,
			'--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost',
		],
	});
	try {
		const worker =
			context.serviceWorkers()[0] ??
			(await context.waitForEvent('serviceworker'));

		// An account with one login, made in the web app.
		const web = await context.newPage();
		await web.goto('/');
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);
		await newItem(web, 'login', 'Bank Ann');
		await web.getByTestId('value-username').fill('ann@bank.test');
		await web.getByTestId('value-password').fill('Ann-pw-1');
		await web.getByTestId('value-url').fill('http://bank.example');
		await save(web);

		// Connect through the web app, then unlock in the popup.
		const popup = await context.newPage();
		await popup.goto(
			`chrome-extension://${new URL(worker.url()).host}/popup.html`
		);
		await popup.getByLabel('Server address').fill(SERVER);
		const [tab] = await Promise.all([
			context.waitForEvent('page'),
			popup.getByRole('button', { name: 'Connect', exact: true }).click(),
		]);
		await expect(tab).toHaveURL(`${SERVER}/connect-extension`);
		await tab.getByTestId('connect-extension').click();
		await expect(tab.getByTestId('connect-done')).toBeVisible();
		await tab.close();
		await popup.reload();
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();

		const page = await context.newPage();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		const overlay = (id: string) =>
			page.locator(`wirevault-menu [data-testid="${id}"]`);
		// A user's click: after the overlay's 300 ms click gate.
		async function press(target: Locator) {
			await target.waitFor();
			await page.waitForTimeout(350);
			await target.click();
		}
		// The overlay's icon on `field`, once the page's script found the
		// form.
		async function icon(field: string) {
			await expect(async () => {
				await page.locator('body').click({ position: { x: 1, y: 1 } });
				await page.locator(field).click();
				await expect(overlay('menu-icon')).toBeVisible({
					timeout: 1_000,
				});
			}).toPass();
			await press(overlay('menu-icon'));
		}
		// Sends the form with Enter; the form loads the page again.
		async function send(field: string) {
			await Promise.all([
				page.waitForEvent('load'),
				page.locator(field).press('Enter'),
			]);
		}

		// Fill: after picking the entry in the list.
		await page.goto(at('bank.example', 'login.html'));
		await icon('#user');
		await press(overlay('menu-item').filter({ hasText: 'Bank Ann' }));
		await expect(page.locator('#user')).toHaveValue('ann@bank.test');
		await expect(page.locator('#pass')).toHaveValue('Ann-pw-1');

		// Save: a new sign-in, saved after the click.
		await page.goto(at('shop.test', 'login.html'));
		await page.locator('#user').fill('cy@shop.test');
		await page.locator('#pass').fill('Shop-pw-1');
		await send('#pass');
		await expect(overlay('save-dialog')).toHaveAttribute(
			'aria-label',
			'Save this login?'
		);
		await press(overlay('save-confirm'));
		await expect(overlay('save-dialog')).toHaveCount(0);

		// Generator: a registration form, the generated password saved.
		await page.goto(at('gen.test', 'register.html'));
		await page.locator('#email').fill('dee@gen.test');
		await icon('#new');
		await press(overlay('menu-generate'));
		// Filled once the background answered.
		await expect(page.locator('#new')).toHaveValue(/^.{20}$/);
		const made = await page.locator('#new').inputValue();
		expect(made).toHaveLength(20);
		await expect(page.locator('#repeat')).toHaveValue(made);
		await send('#repeat');
		await press(overlay('save-confirm'));
		await expect(overlay('save-dialog')).toHaveCount(0);

		// Both reached the vault: the web app shows them, and the generated
		// password fills on the site's sign-in form.
		await begin(web);
		await expect(row(web, 'shop.test')).toBeVisible();
		await expect(row(web, 'gen.test')).toBeVisible();
		await page.bringToFront();
		await page.goto(at('gen.test', 'login.html'));
		await icon('#user');
		await press(overlay('menu-item').filter({ hasText: 'gen.test' }));
		await expect(page.locator('#pass')).toHaveValue(made);

		// A passkey: registered into a new entry, then signed in with.
		await page.goto(RP);
		const status = page.getByTestId('rp-status');
		await page.getByRole('button', { name: 'Register' }).click();
		await expect(overlay('passkey-dialog')).toHaveAttribute(
			'aria-label',
			'Save the passkey in WireVault?'
		);
		await press(overlay('passkey-confirm'));
		await expect(status).toHaveText('registered');
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(overlay('passkey-dialog')).toHaveAttribute(
			'aria-label',
			'Sign in as alice?'
		);
		await press(overlay('passkey-confirm'));
		await expect(status).toHaveText('signed in');

		// Lock: the list offers nothing, nothing is filled.
		await popup.bringToFront();
		await popup.getByTestId('lock').click();
		await expect(popup.getByTestId('unlock-form')).toBeVisible();
		await page.bringToFront();
		await page.goto(at('bank.example', 'login.html'));
		await icon('#user');
		await page.waitForTimeout(500);
		await expect(overlay('menu-item')).toHaveCount(0);
		await expect(page.locator('#pass')).toHaveValue('');
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await new Promise((done) => fixtures.close(done));
		rmSync(dir, { recursive: true, force: true });
	}
});
