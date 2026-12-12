import { chromium, expect, test, type BrowserContext } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertE2eDatabase, query } from '../../web/e2e/database';
import {
	MASTER_PASSWORD,
	readCodesAndContinue,
	setMasterPassword,
} from '../../web/e2e/helpers';

// The extension against a server in WireCloud mode
// (playwright.wirecloud.config.ts): connected through the web app after the
// WireCloud sign-in, and connected again once the 12-hour limit ended its
// session. Needs the e2e build (`npm run build:e2e`).
const SERVER = 'http://localhost:8080';
const FAKE = 'http://127.0.0.1:8090';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');

// Through the web app's connect page, opened by the popup.
async function connect(context: BrowserContext, start: () => Promise<void>) {
	const [tab] = await Promise.all([context.waitForEvent('page'), start()]);
	await expect(tab).toHaveURL(`${SERVER}/connect-extension`);
	await tab.getByTestId('connect-extension').click();
	await expect(tab.getByTestId('connect-done')).toBeVisible();
	await tab.close();
}

test('connects through the WireCloud sign-in and again after the 12-hour limit', async () => {
	assertE2eDatabase();
	const dir = mkdtempSync(join(tmpdir(), 'wv-extension-'));
	const context = await chromium.launchPersistentContext(dir, {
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

		// The account WireCloud signs in next (with its plan, as WireCloud's
		// contract sends it).
		const next = await fetch(`${FAKE}/test/next`, {
			method: 'POST',
			body: JSON.stringify({
				sub: 'erin',
				email: 'erin@example.test',
				name: 'erin',
				wc: {
					ver: 1,
					memberships: [
						{
							company: 'acme',
							name: 'Acme-Cloud-Org',
							tool_role: 'owner',
							teams: [],
							plan: { key: 'team', limits: { vaults: 1 } },
						},
					],
					private_access: true,
				},
			}),
		});
		expect(next.status).toBe(200);

		// Signed in in the web app through WireCloud, no password here.
		const web = await context.newPage();
		await web.goto('/login');
		await web
			.getByRole('button', { name: 'Sign in with WireCloud' })
			.click();
		await setMasterPassword(web, MASTER_PASSWORD);
		await readCodesAndContinue(web);

		const popup = await context.newPage();
		await popup.goto(
			`chrome-extension://${new URL(worker.url()).host}/popup.html`
		);
		await popup.getByLabel('Server address').fill(SERVER);
		await connect(context, () =>
			popup.getByRole('button', { name: 'Connect', exact: true }).click()
		);
		await popup.reload();
		await expect(popup.getByTestId('connected')).toHaveText(
			'Connected to localhost:8080'
		);
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();

		// 12 hours later: the server ends the extension's session, the
		// popup asks to connect again, which works without a new sign-in
		// while the web app's session is fresh. Disconnecting first drops
		// the 30 s offline copy, so the popup asks the server.
		await popup.getByTestId('lock').click();
		await popup.getByTestId('disconnect').click();
		await popup.getByLabel('Server address').fill(SERVER);
		await connect(context, () =>
			popup.getByRole('button', { name: 'Connect', exact: true }).click()
		);
		await query(
			"UPDATE Session SET createdAt = NOW() - INTERVAL 13 HOUR WHERE userAgent LIKE 'WireVault extension%'"
		);
		await popup.reload();
		await expect(popup.getByTestId('expired')).toBeVisible();
		await connect(context, () => popup.getByTestId('reconnect').click());
		await popup.reload();
		await expect(popup.getByTestId('unlock-form')).toBeVisible();
		await popup.getByLabel('Master password').fill(MASTER_PASSWORD);
		await popup.getByRole('button', { name: 'Unlock' }).click();
		await expect(popup.getByTestId('vault')).toBeVisible();
	} finally {
		await context.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
