import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig, type WxtUnimportOptions } from 'wxt';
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

// The overlay's CSS in px: in a page, rem follows the page's root font size
// (spike Q1). Values only, never selectors or data URLs (fonts).
const remToPx = {
	postcssPlugin: 'wirevault-rem-to-px',
	Declaration(decl: {
		value: string;
		source?: { input: { file?: string } };
	}) {
		if (
			!decl.source?.input.file?.includes('inline-menu.content') ||
			decl.value.includes('url(')
		)
			return;
		decl.value = decl.value.replace(
			/(\d*\.?\d+)rem\b/g,
			(_, n: string) => `${Number(n) * 16}px`
		);
	},
};

export default defineConfig({
	modules: ['@wxt-dev/module-vue'],
	// No auto-imports into the shared packages: they import what they use,
	// and a guess there (`status` of ApiError taken for utils/session.ts)
	// pulls the extension's storage into content scripts. WXT hands these
	// options to unimport's Vite plugin, whose `exclude` its type lacks.
	imports: {
		exclude: [/[\\/]node_modules[\\/]/, /[\\/]packages[\\/]/],
	} as WxtUnimportOptions,
	manifest: ({ browser }) => ({
		name: 'WireVault',
		description: 'Zero-knowledge password manager.',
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
		// None in a store build: the e2e build's test hosts only.
		...(e2eHosts.length ? { host_permissions: e2eHosts } : {}),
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
				// Nothing leaves the device except to the user's own server;
				// Firefox 140+ shows this at install, older ones ignore it.
				data_collection_permissions: { required: ['none'] },
			},
		},
		action: { default_title: 'WireVault' },
		// Fills the sign-in form of the page (utils/forms/fill.ts).
		commands: {
			'fill-login': {
				suggested_key: { default: 'Ctrl+Shift+L' },
				description: 'Fill the sign-in form',
			},
		},
	}),
	// Mozilla's reviewers rebuild the Firefox package from this zip: it needs
	// the workspace packages and the Rust core, not just apps/extension.
	zip: {
		name: 'wirevault-extension',
		sourcesRoot: '../..',
		excludeSources: [
			'target/**',
			'db-data/**',
			'**/dist/**',
			'**/test-results/**',
			'packages/core-wasm/pkg/**',
			'docs/superpowers/**',
			'WIRELAYER-LUECKEN.md',
			'CLAUDE.md',
			'BAUPLAN.md',
		],
	},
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
		css: { postcss: { plugins: [remToPx] } },
		// The overlay's shadow root is open for Playwright in the e2e build.
		define: {
			'import.meta.env.WIREVAULT_E2E': JSON.stringify(
				e2eHosts.length > 0
			),
		},
		// Fonts as files, not data: URIs.
		build: { assetsInlineLimit: 0 },
		// The popup's crypto worker, a module.
		worker: { format: 'es', plugins: () => [wasmUrl] },
	}),
});
