import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
	plugins: [WxtVitest(), vue()],
	// e2e/ and e2e-wirecloud/ belong to Playwright.
	test: {
		exclude: [
			'e2e/**',
			'e2e-wirecloud/**',
			'node_modules/**',
			'.output/**',
		],
	},
});
