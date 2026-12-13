import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import { wirelayer } from '@wirecore/wirelayer-recipes/vite';
import { defineConfig } from 'vitest/config';
import { authClientSwap } from './authClientSwap';

const webAuthClient = fileURLToPath(
	new URL('../web/src/lib/authClient.ts', import.meta.url)
);

export default defineConfig({
	// As the web app's, plus its pages and components under `@web`.
	plugins: [
		vue(),
		wirelayer({ include: ['.', '../web/src', '../../packages/ui/src'] }),
		tailwindcss(),
		authClientSwap(
			webAuthClient,
			fileURLToPath(new URL('./src/authClient.ts', import.meta.url))
		),
	],
	// The web app's sources, used in place: nothing is copied.
	resolve: {
		alias: {
			'@web': fileURLToPath(new URL('../web/src', import.meta.url)),
		},
	},
	// Tauri's `devUrl`.
	server: { port: 1420, strictPort: true },
	worker: { format: 'es' },
	test: { include: ['src/**/*.test.ts'], environment: 'jsdom' },
	// Fonts as files: the CSP has no `data:` in font-src.
	build: { assetsInlineLimit: 0 },
});
