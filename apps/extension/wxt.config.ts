import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { wirelayer } from '@wirecore/wirelayer-recipes/vite';

// E2E builds only (`npm run build:e2e`): headless Chromium cannot answer the
// permission prompt, so the test hosts (and `<all_urls>` for autofill) are
// granted up front. Never set for a store build.
const e2eHosts = process.env.WIREVAULT_E2E_HOSTS?.split(',') ?? [];

// One `core_bg.wasm` in the extension's root, loaded by URL (spike Q3).
const WASM = fileURLToPath(
	import.meta.resolve('@wirevault/core-wasm/core_bg.wasm')
);

// The glue's fallback `new URL('core_bg.wasm', import.meta.url)` would put
// a second copy into every bundle (inlined as a data: URL in the
// background); every caller passes the URL.
const wasmUrl: Plugin = {
	name: 'wirevault-wasm-url',
	transform(code, id) {
		if (!id.endsWith('core-wasm/pkg/core.js')) return;
		const fallback = "new URL('core_bg.wasm', import.meta.url)";
		if (!code.includes(fallback))
			throw new Error('core.js: the wasm fallback moved');
		return code.replace(
			fallback,
			"(() => { throw new Error('core_bg.wasm: no URL'); })()"
		);
	},
};

export default defineConfig({
	modules: ['@wxt-dev/module-vue'],
	manifest: ({ browser }) => ({
		name: 'WireVault',
		description: 'Zero-knowledge password manager.',
		version: '0.0.0',
		permissions: [
			'storage',
			'scripting',
			// Auto-lock, background sync, emptying the clipboard.
			'alarms',
			// Locks with the screen.
			'idle',
			// The current tab's address for the popup's list.
			'activeTab',
			'clipboardWrite',
			// Chrome's service worker has no clipboard (utils/clipboard.ts).
			...(browser === 'firefox' ? [] : ['offscreen']),
		],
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
	}),
	hooks: {
		'build:publicAssets': (_, files) => {
			files.push({ absoluteSrc: WASM, relativeDest: 'core_bg.wasm' });
		},
	},
	// `wirelayer()` before Tailwind, as in the web app, with the shared
	// components.
	vite: () => ({
		plugins: [
			wirelayer({ include: ['.', '../../packages/ui/src'] }),
			tailwindcss(),
			wasmUrl,
		],
		// Fonts as files, not data: URIs.
		build: { assetsInlineLimit: 0 },
		// The popup's crypto worker, a module.
		worker: { format: 'es', plugins: () => [wasmUrl] },
	}),
});
