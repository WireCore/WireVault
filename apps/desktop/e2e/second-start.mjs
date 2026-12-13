// A second start hands over to the running app and exits; the first
// instance brings its window back and keeps running (Review Focus 3).
// Run through `npm run e2e:smoke` in the desktop container.
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { remote } from 'webdriverio';

const app =
	process.env.WIREVAULT_DESKTOP_BIN ??
	'/workspace/target/debug/wirevault-desktop';
const visibility = 'return document.visibilityState';

const browser = await remote({
	hostname: '127.0.0.1',
	port: 4444,
	logLevel: 'error',
	capabilities: { 'tauri:options': { application: app } },
});
try {
	await browser.$('h2').waitForExist({ timeout: 10_000 });
	await browser.minimizeWindow();
	const before = await browser.execute(visibility);
	if (before !== 'hidden')
		throw new Error(`window not hidden after minimize: ${before}`);

	const start = Date.now();
	const second = spawnSync(app, [], { timeout: 10_000 });
	const ms = Date.now() - start;
	if (second.status !== 0)
		throw new Error(
			`second start: status ${second.status}, signal ${second.signal} after ${ms} ms`
		);

	await browser.waitUntil(
		async () => (await browser.execute(visibility)) === 'visible',
		{ timeout: 5_000, timeoutMsg: 'window did not come back' }
	);
	const title = await browser.getTitle();
	if (title !== 'WireVault')
		throw new Error(`first instance not answering: ${title}`);
	process.stdout.write(
		`ok: second start exited 0 after ${ms} ms, window visible again, first instance running\n`
	);
} finally {
	// Ends the app, or the next session's app would be a second instance.
	await browser.deleteSession();
}
