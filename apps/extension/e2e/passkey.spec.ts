import {
	chromium,
	expect,
	test,
	type BrowserContext,
	type Page,
} from '@playwright/test';
import { resolve } from 'node:path';

const RP = 'http://localhost:5174/';
// Set WITHOUT_EXTENSION=1 to see the browser fail without an authenticator.
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');

let context: BrowserContext;
let page: Page;

test.beforeEach(async () => {
	const args = process.env.WITHOUT_EXTENSION
		? []
		: [
				`--disable-extensions-except=${extensionPath}`,
				`--load-extension=${extensionPath}`,
			];
	// No virtual authenticator: only the extension can answer.
	context = await chromium.launchPersistentContext('', {
		channel: 'chromium',
		args,
	});
	page = await context.newPage();
	await page.goto(RP);
});

test.afterEach(async () => {
	await context.close();
});

const status = () => page.getByTestId('rp-status');

test('registers and signs in with the extension as authenticator', async () => {
	await page.getByRole('button', { name: 'Register' }).click();
	await expect(status()).toHaveText('registered', { timeout: 10_000 });
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(status()).toHaveText('signed in', { timeout: 10_000 });
});

test('a second sign-in sends a higher signCount', async () => {
	await page.getByRole('button', { name: 'Register' }).click();
	await expect(status()).toHaveText('registered', { timeout: 10_000 });
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(status()).toHaveText('signed in', { timeout: 10_000 });
	const first = Number(await status().getAttribute('data-counter'));
	expect(first).toBeGreaterThan(0);

	// The RP rejects a counter that does not grow, so "signed in" again proves it grew.
	await page.getByRole('button', { name: 'Sign in' }).click();
	await expect(status()).toHaveAttribute('data-counter', String(first + 1), {
		timeout: 10_000,
	});
	await expect(status()).toHaveText('signed in');
});
