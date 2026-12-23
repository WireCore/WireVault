import { createApp, reactive } from 'vue';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import type { Candidate } from '@@/utils/candidates';
import type { Field } from '@@/utils/forms/detect';
import type { PasskeyAsk } from '@@/utils/passkeys';
import type { Offer } from '@@/utils/saving';
import { i18n } from '@@/utils/i18n';
import InlineMenu from '@@/components/InlineMenu.vue';
import css from './style.css?inline';

/// The autofill script's overlay: the icon in a field, the list of entries
/// or the generator, the hint after copying a code, the question to save a
/// login; and the passkey relay's question. The list holds titles and user
/// names, so it lives in a closed shadow root that page scripts cannot read
/// (open in the e2e build only, for Playwright).

/// After a fill: a field not shown stayed empty, the one-time code was
/// copied.
export type Hint = 'unseen' | 'copied';
/// What the overlay shows: the icon on `field`, the list (null: closed) or
/// the generator's offer, the hints at a field, the question to save and
/// the passkey question (null: none); `enter` counts the requests to move
/// the focus into the list or the generator (keyboard).
export type View = {
	field: Field | null;
	candidates: Candidate[] | null;
	generate: boolean;
	hint: { field: Field; hints: readonly Hint[] } | null;
	offer: Offer | null;
	passkey: PasskeyAsk | null;
	enter: number;
};
export type MenuEvents = {
	// A trusted click on the icon.
	icon: () => void;
	// A trusted click on an entry (after the question for a downgrade).
	pick: (id: string) => void;
	// A trusted click on "generate a secure password".
	generate: () => void;
	// Trusted clicks in the question to save: save (into `vault`), never
	// for this site; and "not now".
	save: (vault: string) => void;
	never: () => void;
	dismiss: () => void;
	// Trusted clicks in the passkey question: the entry (or "new") to save
	// into, the passkey to sign in with; never on this site. And "not with
	// WireVault".
	passkey: (id: string) => void;
	passkeyOff: () => void;
	passkeyBrowser: () => void;
};
export type Menu = {
	// The overlay's element in the page, once mounted.
	readonly host: HTMLElement | undefined;
	show(field: Field): void;
	list(candidates: Candidate[]): void;
	generator(): void;
	// The focus into the list or the generator, once shown.
	enter(): void;
	hint(field: Field, hints: readonly Hint[]): void;
	// The list or the generator closed, the icon stays.
	close(): void;
	hide(): void;
	offer(offer: Offer | null): void;
	passkey(ask: PasskeyAsk | null): void;
};

declare global {
	// From this script to the autofill script and the passkey relay: the
	// extension's content scripts share their world, the page has its own.
	// One overlay per frame; each caller adds the events it handles.
	var wirevaultMenu: ((events: Partial<MenuEvents>) => Menu) | undefined;
}

// Injected by the background on demand (entrypoints/background.ts).
export default defineContentScript({
	registration: 'runtime',
	main(ctx) {
		// Once per frame; a page element of that name (DOM clobbering) is
		// not the overlay.
		if (typeof globalThis.wirevaultMenu === 'function') return;
		const events: Partial<MenuEvents> = {};
		let menu: Menu | undefined;
		globalThis.wirevaultMenu = (added) => {
			Object.assign(events, added);
			return (menu ??= create());
		};
		function create(): Menu {
			const view = reactive<View>({
				field: null,
				candidates: null,
				generate: false,
				hint: null,
				offer: null,
				passkey: null,
				enter: 0,
			});
			let host: HTMLElement | undefined;
			void createShadowRootUi(ctx, {
				name: 'wirevault-menu',
				position: 'inline',
				anchor: 'body',
				mode: import.meta.env.WIREVAULT_E2E ? 'open' : 'closed',
				// The page's key handlers do not see typing in the search.
				isolateEvents: true,
				css: css.replaceAll(':root', ':host'),
				onMount(container) {
					const app = createApp(InlineMenu, {
						view,
						// The caller's handler at the time of the event.
						onIcon: () => events.icon?.(),
						onPick: (id: string) => events.pick?.(id),
						onGenerate: () => events.generate?.(),
						onSave: (vault: string) => events.save?.(vault),
						onNever: () => events.never?.(),
						onDismiss: () => events.dismiss?.(),
						onPasskey: (id: string) => events.passkey?.(id),
						onPasskeyOff: () => events.passkeyOff?.(),
						onPasskeyBrowser: () => events.passkeyBrowser?.(),
						onClose: close,
					});
					app.use(i18n).mount(container);
					return app;
				},
				onRemove: (app) => app?.unmount(),
			}).then((ui) => {
				ui.mount();
				host = ui.shadowHost;
			});
			// A page that rebuilt its body dropped the overlay.
			const attach = () => {
				if (host && !host.isConnected) document.body.append(host);
			};
			let hintTimer: ReturnType<typeof setTimeout> | undefined;
			function close() {
				view.candidates = null;
				view.generate = false;
			}
			return {
				get host() {
					return host;
				},
				show(field) {
					attach();
					if (view.field !== field) {
						view.candidates = null;
						view.generate = false;
					}
					view.field = field;
				},
				list(candidates) {
					view.candidates = candidates;
				},
				generator() {
					view.generate = true;
				},
				enter() {
					view.enter++;
				},
				hint(field, hints) {
					view.hint = { field, hints };
					clearTimeout(hintTimer);
					hintTimer = setTimeout(() => (view.hint = null), 5000);
				},
				close,
				hide() {
					view.field = null;
					view.candidates = null;
					view.generate = false;
				},
				offer(offer) {
					attach();
					view.offer = offer;
				},
				passkey(ask) {
					attach();
					view.passkey = ask;
				},
			};
		}
	},
});
