import { chromium, expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { assertE2eDatabase } from '../../web/e2e/database';
import {
	ADMIN,
	MASTER_PASSWORD,
	begin,
	quietStart,
	readCodesAndContinue,
	setMasterPassword,
	submitCredentials,
} from '../../web/e2e/helpers';

// What `evaluate` runs in an extension page has the `chrome` API.
declare const chrome: typeof browser;

// Needs the e2e build (`npm run build:e2e`): headless Chromium cannot answer
// the host permission prompt, so that build has the server's host granted.
const SERVER = 'http://localhost:8080';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');

test.setTimeout(120_000);

// The spec starts with a quiet window for the sign-in limit (pace()).
test.beforeAll(() => quietStart());
// An empty database (the first account is the admin), whichever spec ran
// before.
test.beforeEach(() => {
	assertE2eDatabase();
	execFileSync('npx', ['prisma', 'migrate', 'reset', '--force'], {
		cwd: '../server',
		stdio: 'pipe',
	});
});

async function toSessions(page: Page) {
	await begin(page);
	await page.getByRole('link', { name: 'Settings' }).click();
	await page.getByRole('link', { name: 'Sessions' }).click();
	await expect(page.getByTestId('sessions')).toBeVisible();
	return page
		.getByTestId('sessions')
		.getByTestId('session')
		.filter({ hasText: 'WireVault extension' });
}

test('connects through the web app, shows up as a session and disconnects', async () => {
	const context = await chromium.launchPersistentContext('', {
		channel: 'chromium',
		baseURL: SERVER,
		args: [
			`--disable-extensions-except=${extensionPath}`,
			`--load-extension=${extensionPath}`,
		],
	});
	try {
		const worker =
			context.serviceWorkers()[0] ??
			(await context.waitForEvent('serviceworker'));
		const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`;

		// A fresh account, signed in in this browser.
		const web = await context.newPage();
		await web.goto('/');
		await expect(web).toHaveURL(/\/setup$/);
		await submitCredentials(web, ADMIN, 'Create account');
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);

		const popup = await context.newPage();
		await popup.goto(popupUrl);
		await popup.getByLabel('Server address').fill(SERVER);
		const [tab] = await Promise.all([
			context.waitForEvent('page'),
			popup.getByRole('button', { name: 'Connect', exact: true }).click(),
		]);
		await expect(tab).toHaveURL(`${SERVER}/connect-extension`);
		await tab.getByTestId('connect-extension').click();
		await expect(tab.getByTestId('connect-done')).toBeVisible();

		await popup.reload();
		await expect(popup.getByTestId('connected')).toHaveText(
			'Connected to localhost:8080'
		);
		await expect(await toSessions(web)).toHaveCount(1);
		// The e2e build holds page access already: the popup does not ask
		// for it (a store build shows the action; see test/siteAccess.test.ts).
		expect(
			await popup.evaluate(() =>
				chrome.permissions.contains({ origins: ['<all_urls>'] })
			)
		).toBe(true);
		await popup.waitForTimeout(500);
		await expect(popup.getByTestId('site-access')).toHaveCount(0);

		await popup.getByTestId('disconnect').click();
		await expect(popup.getByTestId('connect-form')).toBeVisible();
		await expect(await toSessions(web)).toHaveCount(0);
	} finally {
		await context.close();
	}
});
