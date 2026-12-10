import { defineConfig } from '@playwright/test';
import { assertE2eDatabase } from './e2e/database';

// Before the web server resets the database.
assertE2eDatabase();

const env = {
	// Test value only.
	BETTER_AUTH_SECRET: 'e2e-test-secret-0123456789abcdef0123456789',
	WEB_ROOT: 'apps/web/dist',
	HIBP_MODE: 'offline',
	HIBP_DATA_DIR: 'apps/web/e2e/fixtures/hibp',
	// Three browsers share one address and every load fetches the assets.
	RATE_LIMIT_MAX: '6000',
	LOG_LEVEL: 'warn',
};

export default defineConfig({
	testDir: 'e2e',
	// One browser at a time: the machine has little RAM.
	workers: 1,
	reporter: 'list',
	use: { baseURL: 'http://localhost:8080' },
	projects: [
		{ name: 'chromium', use: { browserName: 'chromium' } },
		{ name: 'firefox', use: { browserName: 'firefox' } },
	],
	// The built server serves the built web app, as in production.
	webServer: [
		{
			// Empty database first, then the server (DATABASE_URL comes from Compose).
			command:
				'sh -c "cd apps/server && npx prisma migrate reset --force && cd ../.. && node apps/server/dist/server.js"',
			cwd: '../..',
			url: 'http://localhost:8080/health',
			timeout: 120_000,
			env: {
				...env,
				PUBLIC_URL: 'http://localhost:8080',
				SERVER_PORT: '8080',
			},
		},
		{
			// The same server on the same database with mail to maildev (of the
			// dev Compose project), for the recovery mails of recovery.spec.ts.
			// Separate, because with mail every sign-up waits for a verified
			// address and invitations are no longer shown as a link. It starts
			// for every run, and its mails stay in the maildev inbox.
			command: 'node apps/server/dist/server.js',
			cwd: '../..',
			url: 'http://localhost:8090/health',
			timeout: 120_000,
			env: {
				...env,
				PUBLIC_URL: 'http://localhost:8090',
				SERVER_PORT: '8090',
				SMTP_HOST: 'wirevault_maildev',
				SMTP_PORT: '1025',
				SMTP_FROM: 'wirevault@example.test',
			},
		},
	],
});
