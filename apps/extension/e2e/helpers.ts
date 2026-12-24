import {
	chromium,
	expect,
	type BrowserContext,
	type Locator,
	type Page,
} from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { basename, join, resolve } from 'node:path';

// Shared by the extension specs. They need the e2e build
// (`npm run build:e2e`, see connect.spec.ts).
export const SERVER = 'http://localhost:8080';
const extensionPath = resolve(import.meta.dirname, '../.output/chrome-mv3');
const FIXTURES = resolve(import.meta.dirname, '../test/fixtures');

// The fixture pages under every host name: Chromium resolves them all to
// this machine (`--host-resolver-rules`), the port tells them apart from the
// WireVault server. With `tls` (a test certificate, which the browser then
// must accept: `--ignore-certificate-errors`) over https.
export async function serveFixtures(tls?: { key: Buffer; cert: Buffer }) {
	const serve: RequestListener = (req, res) => {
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
	};
	const server = tls ? createTlsServer(tls, serve) : createServer(serve);
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return {
		port: (server.address() as AddressInfo).port,
		close: () => new Promise((done) => server.close(done)),
	};
}

// A board's screenshots, light and dark, in design-shots/ (not committed;
// outside Playwright's output directory, which every run clears): the popup
// and the overlay follow the colour scheme. Only with WIREVAULT_SHOTS=1, so
// ordinary runs stay lean.
export async function boardShot(page: Page, name: string, of?: Locator) {
	if (!process.env.WIREVAULT_SHOTS) return;
	for (const scheme of ['light', 'dark'] as const) {
		await page.emulateMedia({ colorScheme: scheme });
		await page.evaluate(() => document.fonts.ready);
		// The buttons' colour transition.
		await page.waitForTimeout(400);
		await (of ?? page).screenshot({
			path: `design-shots/${name}-${scheme}.png`,
		});
	}
	await page.emulateMedia({ colorScheme: null });
}

// A browser profile in `dir` (kept for a restart) with the extension;
// `args`: more Chromium switches.
export async function launch(dir: string, args: string[] = []) {
	const context = await chromium.launchPersistentContext(dir, {
		channel: 'chromium',
		baseURL: SERVER,
		args: [
			`--disable-extensions-except=${extensionPath}`,
			`--load-extension=${extensionPath}`,
			'--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost',
			...args,
		],
	});
	const worker =
		context.serviceWorkers()[0] ??
		(await context.waitForEvent('serviceworker'));
	const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
	return { context, worker, popupUrl };
}

// Connects through the web app (signed in in this browser); the popup then
// shows the unlock form.
export async function connectExtension(
	context: BrowserContext,
	popupUrl: string
) {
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
	await tab.close();
	await popup.reload();
	await expect(popup.getByTestId('unlock-form')).toBeVisible();
	return popup;
}
