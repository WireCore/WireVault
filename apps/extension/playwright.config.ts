import { defineConfig } from '@playwright/test';
import { assertE2eDatabase } from '../web/e2e/database';

// Before the server resets the database.
assertE2eDatabase();

export default defineConfig({
	testDir: 'e2e',
	// One browser at a time: the machine has little RAM.
	workers: 1,
	reporter: 'list',
	timeout: 30_000,
	webServer: [
		{
			command: 'node e2e/rp/server.ts',
			url: 'http://localhost:5174/',
			reuseExistingServer: false,
		},
		{
			// The built server with the built web app on an empty e2e
			// database after the suite lock, as in the web app's e2e run
			// (connect.spec.ts).
			command: 'npx tsx apps/web/e2e/suiteServer.ts',
			cwd: '../..',
			url: 'http://localhost:8080/health',
			timeout: 120_000,
			env: {
				// Test value only.
				BETTER_AUTH_SECRET:
					'e2e-test-secret-0123456789abcdef0123456789',
				WEB_ROOT: 'apps/web/dist',
				HIBP_MODE: 'offline',
				HIBP_DATA_DIR: 'apps/web/e2e/fixtures/hibp',
				// Several browsers share one address (vault.spec.ts).
				RATE_LIMIT_MAX: '6000',
				LOG_LEVEL: 'warn',
				// The default /data/files does not exist in the e2e container.
				STORAGE_PATH: '/tmp/wirevault-e2e-files',
				PUBLIC_URL: 'http://localhost:8080',
				SERVER_PORT: '8080',
			},
		},
	],
});
