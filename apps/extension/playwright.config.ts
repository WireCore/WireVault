import { defineConfig } from '@playwright/test';

export default defineConfig({
	testDir: 'e2e',
	// One browser at a time: the machine has little RAM.
	workers: 1,
	reporter: 'list',
	timeout: 30_000,
	webServer: {
		command: 'node e2e/rp/server.ts',
		url: 'http://localhost:5174/',
		reuseExistingServer: false,
	},
});
