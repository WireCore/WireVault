// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp, reactive } from 'vue';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { View } from '../entrypoints/inline-menu.content';
import { i18n } from '../utils/i18n';
import InlineMenu from '../components/InlineMenu.vue';
import { dispatchTrusted } from './trusted';

// "Generate a secure password" behind the real click gate, in a shadow root
// as on a page (jsdom has no layout: plain styles, the overlay on top).
let generated: number;
let button: () => HTMLButtonElement;

beforeEach(() => {
	vi.useFakeTimers({
		toFake: [
			'performance',
			'requestAnimationFrame',
			'cancelAnimationFrame',
		],
	});
	// The page's view of the overlay: plain (the rest of the style is jsdom's).
	const plain: Record<string, string> = {
		opacity: '1',
		visibility: 'visible',
		filter: 'none',
		clipPath: 'none',
		maskImage: 'none',
		mixBlendMode: 'normal',
		transform: 'none',
		scale: 'none',
		zoom: '1',
	};
	const real = window.getComputedStyle.bind(window);
	vi.spyOn(window, 'getComputedStyle').mockImplementation(
		(el) =>
			new Proxy(real(el), {
				get: (style, key: string) => {
					if (key in plain) return plain[key];
					const value = Reflect.get(style, key, style) as unknown;
					return typeof value === 'function'
						? value.bind(style)
						: value;
				},
			})
	);
	window.matchMedia = (() => ({
		matches: false,
		addEventListener: () => {},
		removeEventListener: () => {},
	})) as unknown as typeof window.matchMedia;
	Object.assign(fakeBrowser, {
		dom: { openOrClosedShadowRoot: (el: Element) => el.shadowRoot },
	});
	document.body.innerHTML = '<input id="new" type="password" />';
	const host = document.createElement('wirevault-menu');
	document.body.append(host);
	const container = document.createElement('div');
	host.attachShadow({ mode: 'open' }).append(container);
	document.elementsFromPoint = () => [host];
	const view = reactive<View>({
		field: document.getElementById('new') as HTMLInputElement,
		candidates: null,
		generate: true,
		hint: null,
		offer: null,
		passkey: null,
		enter: 0,
	});
	generated = 0;
	createApp(InlineMenu, { view, onGenerate: () => generated++ })
		.use(i18n)
		.mount(container);
	button = () =>
		host.shadowRoot!.querySelector<HTMLButtonElement>(
			'[data-testid="menu-generate"]'
		)!;
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	delete (fakeBrowser as { dom?: unknown }).dom;
});

const click = (isTrusted: boolean) => {
	const event = new MouseEvent('click', {
		bubbles: true,
		detail: 1,
		clientX: 5,
		clientY: 5,
	});
	if (isTrusted) dispatchTrusted(button(), event);
	else button().dispatchEvent(event);
};

test('a page script cannot generate: its click is not the user’s', () => {
	vi.advanceTimersByTime(400);
	click(false);
	expect(generated).toBe(0);
	click(true);
	expect(generated).toBe(1);
});

test('a click in the first 300 ms after the generator appeared does not count', () => {
	vi.advanceTimersByTime(100);
	click(true);
	expect(generated).toBe(0);
	vi.advanceTimersByTime(300);
	click(true);
	expect(generated).toBe(1);
});
