import { defineConfig } from '@playwright/test';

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
	webServer: {
		command: 'node apps/server/dist/server.js',
		cwd: '../..',
		url: 'http://localhost:8080/health',
		env: {
			WEB_ROOT: 'apps/web/dist',
			HIBP_MODE: 'off',
			SERVER_PORT: '8080',
			LOG_LEVEL: 'warn',
		},
	},
});
