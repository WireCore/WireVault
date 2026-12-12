import { createApp, reactive } from 'vue';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import type { Candidate } from '@@/utils/candidates';
import { i18n } from '@@/utils/i18n';
import InlineMenu from '@@/components/InlineMenu.vue';
import css from './style.css?inline';

/// The autofill script's overlay: the icon in a field, the list of entries,
/// the hint after copying a code. The list holds titles and user names, so
/// it lives in a closed shadow root that page scripts cannot read (open in
/// the e2e build only, for Playwright).

/// What the overlay shows: the icon on `field`, the list (null: closed),
/// the hint at a field.
export type View = {
	field: HTMLInputElement | null;
	candidates: Candidate[] | null;
	hint: HTMLInputElement | null;
};
export type MenuEvents = {
	// A trusted click on the icon.
	icon: () => void;
	// A trusted click on an entry (after the question for a downgrade).
	pick: (id: string) => void;
};
export type Menu = {
	// The overlay's element in the page, once mounted.
	readonly host: HTMLElement | undefined;
	show(field: HTMLInputElement): void;
	list(candidates: Candidate[]): void;
	hint(field: HTMLInputElement): void;
	hide(): void;
};

declare global {
	// From this script to the autofill script: the extension's content
	// scripts share their world, the page has its own.
	var wirevaultMenu: ((events: MenuEvents) => Menu) | undefined;
}

// Injected by the background on demand (entrypoints/background.ts).
export default defineContentScript({
	registration: 'runtime',
	main(ctx) {
		if (globalThis.wirevaultMenu) return;
		globalThis.wirevaultMenu = (events) => {
			const view = reactive<View>({
				field: null,
				candidates: null,
				hint: null,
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
						onIcon: events.icon,
						onPick: events.pick,
						onClose: () => (view.candidates = null),
					});
					app.use(i18n).mount(container);
					return app;
				},
				onRemove: (app) => app?.unmount(),
			}).then((ui) => {
				ui.mount();
				host = ui.shadowHost;
			});
			let hintTimer: ReturnType<typeof setTimeout> | undefined;
			return {
				get host() {
					return host;
				},
				show(field) {
					// A page that rebuilt its body dropped the overlay.
					if (host && !host.isConnected) document.body.append(host);
					if (view.field !== field) view.candidates = null;
					view.field = field;
				},
				list(candidates) {
					view.candidates = candidates;
				},
				hint(field) {
					view.hint = field;
					clearTimeout(hintTimer);
					hintTimer = setTimeout(() => (view.hint = null), 5000);
				},
				hide() {
					view.field = null;
					view.candidates = null;
				},
			};
		};
	},
});
