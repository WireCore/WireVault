import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import { wirelayer } from '@wirecore/wirelayer-recipes/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	// `wirelayer()` before Tailwind, so only the classes of the components in
	// use end up in the CSS; it also searches the shared components.
	plugins: [
		vue(),
		wirelayer({ include: ['.', '../../packages/ui/src'] }),
		tailwindcss(),
	],
	server: { port: 8080, host: '0.0.0.0' },
	// The worker is an ES module: it imports the wasm glue.
	worker: { format: 'es' },
	// e2e/ belongs to Playwright.
	test: {
		include: ['src/**/*.test.ts'],
		environment: 'jsdom',
		setupFiles: ['src/testSetup.ts'],
	},
	// Small fonts would become data: URIs, which the CSP (no `data:` in
	// font-src) blocks. Emit them as files.
	build: { assetsInlineLimit: 0 },
});
