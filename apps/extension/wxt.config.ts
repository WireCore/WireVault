import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { wirelayer } from '@wirecore/wirelayer-recipes/vite';

// E2E builds only (`npm run build:e2e`): headless Chromium cannot answer the
// permission prompt, so the test server's host is granted up front. Never set
// for a store build.
const e2eHosts = process.env.WIREVAULT_E2E_HOSTS?.split(',') ?? [];

export default defineConfig({
	modules: ['@wxt-dev/module-vue'],
	manifest: {
		name: 'WireVault',
		description: 'Zero-knowledge password manager.',
		version: '0.0.0',
		permissions: ['storage', 'scripting'],
		// Spike only: the local relying party and the manual-test site, never
		// every website (the spike stores passkeys unencrypted).
		host_permissions: [
			...new Set([
				'http://localhost/*',
				'https://webauthn.io/*',
				...e2eHosts,
			]),
		],
		// The server's host is asked for when the user enters it.
		optional_host_permissions: ['<all_urls>'],
		// The core runs as WebAssembly; MV3's default CSP forbids compiling it.
		content_security_policy: {
			extension_pages:
				"script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
		},
		// MAIN-world content scripts need Firefox 128+ (MV3).
		browser_specific_settings: {
			gecko: {
				id: 'wirevault@wirecore.net',
				strict_min_version: '128.0',
			},
		},
		action: { default_title: 'WireVault' },
	},
	// `wirelayer()` before Tailwind, as in the web app.
	vite: () => ({
		plugins: [wirelayer({ include: ['.'] }), tailwindcss()],
		// Fonts as files, not data: URIs.
		build: { assetsInlineLimit: 0 },
	}),
});
