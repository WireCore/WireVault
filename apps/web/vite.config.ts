import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import { wirelayer } from '@wirecore/wirelayer-recipes/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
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
	// `--mode send`: the public Send and request pages (`send.html`, served
	// for `/s/:id` and `/r/:id`), built on their own after the app into the
	// same `dist`. Chunks shared with the app would carry the app's code.
	build: {
		assetsInlineLimit: 0,
		...(mode === 'send' && {
			emptyOutDir: false,
			rolldownOptions: { input: 'send.html' },
		}),
	},
}));
