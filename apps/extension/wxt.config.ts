import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, type Plugin } from 'vite';
import type { UnimportPluginOptions } from 'unimport/unplugin';
import { defineConfig, type WxtUnimportOptions } from 'wxt';
import tailwindcss from '@tailwindcss/vite';
import { wirelayer } from '@wirecore/wirelayer-recipes/vite';

// E2E builds only (`npm run build:e2e`): headless Chromium cannot answer the
// permission prompt, so the test hosts (and `<all_urls>` for autofill) are
// granted up front. Never set for a store build.
const e2eHosts = process.env.WIREVAULT_E2E_HOSTS?.split(',') ?? [];

// Development and e2e builds for Chrome and Edge only: the public key that
// fixes the extension id `ajipnaobnafjlgdloanihggglndkaled`. Anyone can load
// an extension with this key and so get this id; only debug builds of the
// desktop app allow it in their native messaging manifests
// (apps/desktop/src-tauri/src/native_messaging/manifests.rs), release builds
// never. Never in a store build: the stores refuse `key` and give their own
// id (docs/releasing.md).
const DEV_KEY =
	'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAr2a2xq7aao/ZNKQ/QuHIMdYsORFq6SsxttYhCUJ6sVWq8BKS65ep8DFxWq/qZLZwL88AJukAIpdQXF1sSrpttQhWNDATuoGT1FDTmd0YWtHP46BBESjDvDymzTOmyv9N7uhkkBLPkaZNKE78QFY0dkv0xIphdcFkeKO9O4waVm48xQnY7rI9kV+Pklt/OjbZynzDS78mZb6XANx9KUAnhab5KMdN3xvJBXhzLF0u+/Xtj8L20yJ7C3sGNDaVU3sziuTnXZbqgE2yL7u9C+YTtkM5d/df4J7O3eE084hFfYO6QoczwnJSq6/uBQHeWam7ZV1/FX/VG4ivuAHGqW6V4QIDAQAB';

// One `core_bg.wasm` in the extension's root, loaded by URL (spike Q3).
// Resolved at build time only: `wxt prepare` (postinstall) loads this config
// before the wasm package is built, and the resolve fails without the file.
const wasmPath = () =>
	fileURLToPath(import.meta.resolve('@wirevault/core-wasm/core_bg.wasm'));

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

// The background never scores a password: zxcvbn and its dictionaries
// (2.5 MB) stay out of the service worker, which the browser parses on every
// start (the popup keeps them in chunks loaded on use). WXT builds each
// entrypoint on its own, with `import.meta.env.ENTRYPOINT` defined.
export const noStrengthInBackground = (): Plugin => {
	let background = false;
	let stubbed = false;
	return {
		name: 'wirevault-no-strength-in-background',
		enforce: 'pre',
		configResolved(config) {
			background =
				config.define?.['import.meta.env.ENTRYPOINT'] ===
				'"background"';
		},
		load(id) {
			if (
				background &&
				id.endsWith('/client/src/lib/passwordStrength.ts')
			) {
				stubbed = true;
				return "export const score = () => Promise.reject(new Error('passwordStrength: not in the background'));";
			}
		},
		buildEnd() {
			if (background && !stubbed)
				throw new Error('background: passwordStrength.ts moved');
		},
	};
};

// The shared packages of this repository (packages/*) and the extension's
// own code, as Vite names their modules.
const here = (path: string) =>
	normalizePath(fileURLToPath(new URL(path, import.meta.url)));
const PACKAGES = here('../../packages/');
const EXTENSION = here('./');

// No auto-imports into the shared packages: they import what they use, and
// a guess there (`status` of ApiError taken for utils/session.ts) pulls the
// extension's storage into content scripts. WXT hands these options to
// unimport's Vite plugin, whose `exclude` its type lacks.
const imports: WxtUnimportOptions & Pick<UnimportPluginOptions, 'exclude'> = {
	exclude: [/[\\/]node_modules[\\/]/, `${PACKAGES}**`],
};

// The build fails if a module of the shared packages imports the
// extension's code or WXT anyway (an auto-import that slipped through).
const sharedStaysShared: Plugin = {
	name: 'wirevault-shared-stays-shared',
	moduleParsed(info) {
		if (!info.id.startsWith(PACKAGES)) return;
		const own = [...info.importedIds, ...info.dynamicallyImportedIds].find(
			(id) =>
				(id.startsWith(EXTENSION) && !id.includes('/node_modules/')) ||
				id.includes('/node_modules/wxt/')
		);
		if (own) throw new Error(`${info.id} imports ${own}`);
	},
};

// The content scripts' size limits: those on every page small, the overlay
// (Vue) below what it would weigh with the client or the strength meter. An
// auto-import of a name the code only uses locally (a parameter `pair`)
// once pulled the whole client into autofill.js (3 MB, which Chrome
// refused to register).
const CONTENT_LIMITS: Record<string, number> = {
	'autofill.js': 100_000,
	'connect.js': 100_000,
	'passkey-main.js': 100_000,
	'passkey-relay.js': 100_000,
	'inline-menu.js': 1_200_000,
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
	imports,
	manifest: ({ browser, mode }) => ({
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
		// Pairing with the desktop app asks for it (utils/desktop.ts).
		optional_permissions: ['nativeMessaging'],
		...(browser !== 'firefox' && (mode === 'development' || e2eHosts.length)
			? { key: DEV_KEY }
			: {}),
		// The core runs as WebAssembly; MV3's default CSP forbids compiling it.
		content_security_policy: {
			extension_pages:
				"script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
		},
		// Firefox 140 (Android 142) is the first with the built-in data
		// consent step that `data_collection_permissions` needs.
		browser_specific_settings: {
			gecko: {
				id: 'wirevault@wirecore.net',
				strict_min_version: '140.0',
				// Vault data leaves the device end-to-end encrypted, for
				// WireCloud to WireCore's server: declared conservatively.
				data_collection_permissions: {
					required: ['authenticationInfo'],
				},
			},
			gecko_android: { strict_min_version: '142.0' },
		},
		action: { default_title: 'WireVault' },
		// Fills the sign-in, card or address form of the page
		// (utils/forms/fill.ts).
		commands: {
			'fill-login': {
				suggested_key: { default: 'Ctrl+Shift+L' },
				description: 'Fill the sign-in, card or address form',
			},
		},
	}),
	// The sources zip for Mozilla is made by scripts/extension-sources.sh from
	// git, never from the working directory (untracked secrets).
	zip: { name: 'wirevault-extension', zipSources: false },
	hooks: {
		'build:publicAssets': (_, files) => {
			files.push({
				absoluteSrc: wasmPath(),
				relativeDest: 'core_bg.wasm',
			});
		},
		// Builds only (`wxt dev` is not minified).
		'build:done': (wxt) => {
			if (wxt.config.mode !== 'production') return;
			for (const [file, limit] of Object.entries(CONTENT_LIMITS)) {
				// eslint-disable-next-line security/detect-non-literal-fs-filename -- a file of this build
				const { size } = statSync(
					join(wxt.config.outDir, 'content-scripts', file)
				);
				if (size > limit)
					throw new Error(
						`content-scripts/${file}: ${size} bytes, the limit is ${limit} (an auto-import that slipped in?)`
					);
			}
		},
	},
	// `wirelayer()` before Tailwind, as in the web app, with the shared
	// components.
	vite: () => ({
		plugins: [
			wirelayer({ include: ['.', '../../packages/ui/src'] }),
			tailwindcss(),
			wasmUrl,
			noStrengthInBackground(),
			sharedStaysShared,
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
