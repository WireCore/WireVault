import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

export default defineConfig({
	plugins: [WxtVitest()],
	// e2e/ belongs to Playwright.
	test: { exclude: ['e2e/**', 'node_modules/**', '.output/**'] },
});
