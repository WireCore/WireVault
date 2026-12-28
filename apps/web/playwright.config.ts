import { defineConfig } from '@playwright/test';
import { assertE2eDatabase } from './e2e/database';
import { SERVER_ENV } from './e2e/helpers';

// Before the web server resets the database.
assertE2eDatabase();

export default defineConfig({
	testDir: 'e2e',
	// The screenshots of Phase 7 run on their own (playwright.design.config.ts).
	testIgnore: 'design.spec.ts',
	// One browser at a time: the machine has little RAM.
	workers: 1,
	reporter: 'list',
	// Without the reload's handover (src/lib/handover.ts) every page load starts
	// locked, as the specs expect; reload.spec.ts turns it on.
	use: { baseURL: 'http://localhost:8080', serviceWorkers: 'block' },
	projects: [
		{ name: 'chromium', use: { browserName: 'chromium' } },
		{ name: 'firefox', use: { browserName: 'firefox' } },
	],
	// The built server serves the built web app, as in production. It first
	// takes the e2e database's suite lock and empties the database
	// (DATABASE_URL comes from Compose). recovery.spec.ts starts a second one
	// with mail itself (`startMailServer`).
	webServer: {
		command: 'npx tsx apps/web/e2e/suiteServer.ts',
		cwd: '../..',
		url: 'http://localhost:8080/health',
		timeout: 120_000,
		env: {
			...SERVER_ENV,
			PUBLIC_URL: 'http://localhost:8080',
			SERVER_PORT: '8080',
		},
	},
});
