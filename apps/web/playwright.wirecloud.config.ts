import { defineConfig } from '@playwright/test';
import { assertE2eDatabase } from './e2e/database';

// The WireCloud mode against the fake WireCloud, Chromium only:
// docker compose --profile e2e run --rm wirevault_e2e sh -c 'cd /workspace && npx -w @wirevault/web playwright test -c playwright.wirecloud.config.ts'
// Like every e2e suite here it takes the e2e database's suite lock before it
// empties the database (e2e/suiteServer.ts): a second suite started next to
// it stops with a message instead of breaking it.

// Before the web server resets the database.
assertE2eDatabase();

const FAKE = 'http://127.0.0.1:8090';
const client = {
	WIRECLOUD_OIDC_CLIENT_ID: 'wirevault',
	// Test value only.
	WIRECLOUD_OIDC_CLIENT_SECRET: 'e2e-client-secret',
	PUBLIC_URL: 'http://localhost:8080',
};

export default defineConfig({
	testDir: 'e2e-wirecloud',
	workers: 1,
	reporter: 'list',
	// As in playwright.config.ts: a reload locks.
	use: { baseURL: 'http://localhost:8080', serviceWorkers: 'block' },
	// Named, as `shot()` (e2e/helpers.ts) photographs in Chromium only.
	projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
	// Started one after the other: the fake first, then the server that
	// signs in through it and serves the built web app.
	webServer: [
		{
			command: 'npx tsx test/helpers/fakeWireCloud.ts',
			cwd: '../server',
			url: `${FAKE}/api/auth/.well-known/openid-configuration`,
			timeout: 60_000,
			env: {
				...client,
				FAKE_WIRECLOUD_PORT: '8090',
				FAKE_WIRECLOUD_URL: FAKE,
			},
		},
		{
			// The suite lock, an empty database (DATABASE_URL comes from
			// Compose), then the server.
			command: 'npx tsx apps/web/e2e/suiteServer.ts',
			cwd: '../..',
			url: 'http://localhost:8080/health',
			timeout: 120_000,
			env: {
				...client,
				// Test value only.
				BETTER_AUTH_SECRET:
					'e2e-test-secret-0123456789abcdef0123456789',
				WEB_ROOT: 'apps/web/dist',
				HIBP_MODE: 'offline',
				HIBP_DATA_DIR: 'apps/web/e2e/fixtures/hibp',
				LOG_LEVEL: 'warn',
				// The default /data/files does not exist in the e2e container.
				STORAGE_PATH: '/tmp/wirevault-e2e-files',
				SERVER_PORT: '8080',
				AUTH_MODE: 'wirecloud',
				WIRECLOUD_URL: FAKE,
			},
		},
	],
});
