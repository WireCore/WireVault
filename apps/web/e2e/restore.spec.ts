import { execFileSync } from 'node:child_process';
import { chromium, expect, type Page } from '@playwright/test';
import { assertE2eDatabase } from './database';
import {
	ADMIN,
	MASTER_PASSWORD,
	quietStart,
	readCodesAndContinue,
	setMasterPassword,
	submitCredentials,
	test,
	vaultLoaded,
} from './helpers';

// "Back" to a page the browser kept in its back/forward cache: it must not undo
// a lock. Playwright switches the cache off and its headless shell has none, so
// this takes a full Chromium of its own.
test.skip(({ browserName }) => browserName !== 'chromium');

let page: Page;
const ready = () =>
	page.evaluate(async () => {
		await navigator.serviceWorker.ready;
		await new Promise((done) => setTimeout(done, 500));
	});
// Counts how often the browser brought a page of this tab back.
const restores = () =>
	page.evaluate(() => Number(sessionStorage.getItem('restores')));

test.beforeAll(async ({ baseURL }) => {
	assertE2eDatabase();
	quietStart();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
	const browser = await chromium.launch({
		ignoreDefaultArgs: ['--disable-back-forward-cache'],
		channel: 'chromium',
	});
	page = await (
		await browser.newContext({ baseURL, serviceWorkers: 'allow' })
	).newPage();
	await page.addInitScript(() =>
		window.addEventListener('pageshow', (event) => {
			if (!event.persisted) return;
			const n = Number(sessionStorage.getItem('restores')) + 1;
			sessionStorage.setItem('restores', String(n));
		})
	);
	await page.goto('/');
	await submitCredentials(page, ADMIN, 'Create account');
	await setMasterPassword(page, MASTER_PASSWORD);
	await readCodesAndContinue(page);
	await vaultLoaded(page);
});
test.afterAll(() => page?.context().browser()?.close());

test('going back to an open page after a lock stays locked', async () => {
	const locked = page.getByLabel('Master password', { exact: true });
	await ready();
	await page.goto('/generator');
	const later = await page.evaluate(() => history.length);
	await page.getByTestId('lock').click();
	await expect(locked).toBeVisible();
	// Past the addresses the lock moved to, to the page that was left open.
	await page.evaluate((n) => history.go(n - 1 - history.length), later);
	await expect.poll(() => restores().catch(() => 0)).toBe(1);
	await expect(locked).toBeVisible();
	await expect(page.getByTestId('lock')).toHaveCount(0);
});
