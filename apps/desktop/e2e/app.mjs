// The app under tauri-driver (WebDriver on 4444), see run.sh. Single
// instance: every session must end its app, or the next one exits at once as
// a second instance, so a session that fails to start or end kills it.
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { remote } from 'webdriverio';

export const APP =
	process.env.WIREVAULT_DESKTOP_BIN ??
	'/workspace/target/debug/wirevault-desktop';

const running = () => spawnSync('pgrep', ['-f', APP]).status === 0;

// Kills what is left of the app and waits until it is gone.
export async function killApp() {
	for (let i = 0; i < 50 && running(); i++) {
		spawnSync('pkill', [i < 25 ? '-TERM' : '-KILL', '-f', APP]);
		await sleep(200);
	}
}

export async function openApp() {
	try {
		return await remote({
			hostname: '127.0.0.1',
			port: 4444,
			logLevel: 'error',
			// The app starts in under a second; one that does not start
			// fails the run instead of hanging it.
			connectionRetryTimeout: 60_000,
			connectionRetryCount: 0,
			capabilities: { 'tauri:options': { application: APP } },
		});
	} catch (error) {
		await killApp();
		throw error;
	}
}

export async function closeApp(browser) {
	try {
		await browser.deleteSession();
	} finally {
		// deleteSession ends the app; this waits for it or kills it.
		await killApp();
	}
}
