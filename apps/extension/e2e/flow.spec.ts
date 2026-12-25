import { expect, test, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertE2eDatabase } from '../../web/e2e/database';
import {
	ADMIN,
	MASTER_PASSWORD,
	begin,
	newItem,
	quietStart,
	readCodesAndContinue,
	row,
	save,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';
import {
	boardShot,
	connectExtension,
	launch,
	serveFixtures,
	tx,
} from './helpers';

// The whole way through in one browser, as a user goes it: connect through
// the web app, unlock, fill, save, generate, a passkey, lock. The single
// steps and their refusals are in the other specs. Needs the e2e build
// (`npm run build:e2e`, see connect.spec.ts).
const RP = 'http://localhost:5174/';
// What `evaluate` runs in an extension page has the `chrome` API.
declare const chrome: typeof browser;

test.setTimeout(240_000);
test.use({ actionTimeout: 20_000 });

// The spec starts with a quiet window for the sign-in limit (pace()).
test.beforeAll(() => quietStart());
test.beforeEach(() => {
	assertE2eDatabase();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

test('connects, unlocks, fills, saves, generates, uses a passkey and locks', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const fixtures = await serveFixtures();
	const at = (host: string, page: string) =>
		`http://${host}:${fixtures.port}/${page}`;
	const { context, popupUrl } = await launch(dir);
	try {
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
		const popup = await connectExtension(context, popupUrl);
		const popupBox = popup.getByTestId('popup');
		await boardShot(popup, 'X-Gesperrt', popupBox);
		await popup.getByLabel(tx('masterPassword')).fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: tx('unlock') }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();
		await boardShot(popup, 'X-Treffer', popupBox);
		await popup.getByTestId('settings').click();
		await boardShot(popup, 'X-Seitenzugriff', popupBox);
		await popup.getByTestId('settings').click();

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
		await expect(overlay('menu-item')).toBeVisible();
		await boardShot(page, 'X-Feld');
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
			tx('save.save')
		);
		await boardShot(page, 'X-Speichern');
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

		// The popup on this page (opened beside it: the page stays the
		// active tab). The page's entry has its own background and turns a
		// step darker under the pointer; the others light up as it is.
		const [list] = await Promise.all([
			context.waitForEvent('page'),
			popup.evaluate(async (url) => {
				const [tab] = await chrome.tabs.query({
					url: '*://gen.test/*',
				});
				await chrome.tabs.create({
					url,
					active: false,
					windowId: tab.windowId,
				});
			}, popupUrl),
		]);
		await expect(list.getByTestId('on-page')).toHaveText(
			`gen.test:${fixtures.port}`
		);
		const items = list.getByTestId('item');
		const own = items.filter({ hasText: 'gen.test' });
		const other = items.filter({ hasText: 'Bank Ann' });
		const color = (item: Locator) =>
			item.evaluate((el) => getComputedStyle(el).backgroundColor);
		const token = (name: string) =>
			own.evaluate((el, name) => {
				const probe = document.createElement('div');
				probe.style.backgroundColor = `var(${name})`;
				el.append(probe);
				const value = getComputedStyle(probe).backgroundColor;
				probe.remove();
				return value;
			}, name);
		const line = await token('--wc-line');
		const line2 = await token('--wc-line-2');
		expect(line).not.toBe(line2);
		await list.mouse.move(0, 0);
		expect(await color(own)).toBe(line);
		expect(await color(other)).toBe('rgba(0, 0, 0, 0)');
		await own.hover();
		expect(await color(own)).toBe(line2);
		await other.hover();
		expect(await color(other)).toBe(line);
		expect(await color(own)).toBe(line);
		await list.close();

		// A passkey: registered into a new entry, then signed in with.
		await page.goto(RP);
		const status = page.getByTestId('rp-status');
		await page.getByRole('button', { name: 'Register' }).click();
		await expect(overlay('passkey-dialog')).toHaveAttribute(
			'aria-label',
			tx('passkey.save')
		);
		await boardShot(page, 'X-Passkey');
		await press(overlay('passkey-confirm'));
		await expect(status).toHaveText('registered');
		await page.getByRole('button', { name: 'Sign in' }).click();
		await expect(overlay('passkey-dialog')).toHaveAttribute(
			'aria-label',
			tx('passkey.signInAs', { user: 'alice' })
		);
		await press(overlay('passkey-confirm'));
		await expect(status).toHaveText('signed in');

		// Lock: the list offers nothing, nothing is filled. The locked answer
		// takes the icon away (and asks for the unlock) instead of a list.
		await popup.bringToFront();
		await popup.getByTestId('lock').click();
		await expect(popup.getByTestId('unlock-form')).toBeVisible();
		await page.bringToFront();
		await page.goto(at('bank.example', 'login.html'));
		await icon('#user');
		await expect(overlay('menu-icon')).toHaveCount(0);
		await expect(overlay('menu-item')).toHaveCount(0);
		await expect(page.locator('#pass')).toHaveValue('');
		expect(errors).toEqual([]);
	} finally {
		await context.close();
		await fixtures.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
