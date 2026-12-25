// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApp, defineComponent, h, ref } from 'vue';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { useClickGate } from '../utils/clickGate';

// The gate on a real (jsdom) shadow root; jsdom has no layout, so the
// computed styles and the hit test are the page's as each test sets them.
let styles: Map<Element, Partial<CSSStyleDeclaration>>;
const PLAIN = {
	opacity: '1',
	visibility: 'visible',
	filter: 'none',
	clipPath: 'none',
	maskImage: 'none',
	mixBlendMode: 'normal',
	transform: 'none',
	scale: 'none',
	rotate: 'none',
	translate: 'none',
	offsetPath: 'none',
	offsetRotate: 'auto',
	zoom: '1',
};
let host: HTMLElement;
let wrapper: HTMLElement;
let trusted: (event: MouseEvent) => boolean;
let hidden: number;
let buttons: HTMLButtonElement[];

beforeEach(() => {
	vi.useFakeTimers({
		toFake: [
			'performance',
			'requestAnimationFrame',
			'cancelAnimationFrame',
		],
	});
	styles = new Map();
	vi.spyOn(window, 'getComputedStyle').mockImplementation(
		(el) =>
			({ ...PLAIN, ...styles.get(el) }) as unknown as CSSStyleDeclaration
	);
	// Chrome's API for the page's closed shadow roots.
	Object.assign(fakeBrowser, {
		dom: { openOrClosedShadowRoot: (el: Element) => el.shadowRoot },
	});
	document.body.innerHTML = '<div id="wrap"></div>';
	wrapper = document.getElementById('wrap')!;
	host = document.createElement('wirevault-menu');
	wrapper.append(host);
	const container = document.createElement('div');
	host.attachShadow({ mode: 'open' }).append(container);
	document.elementsFromPoint = () => [host];
	hidden = 0;
	createApp(
		defineComponent({
			setup() {
				const root = ref<HTMLElement | null>(null);
				trusted = useClickGate(
					root,
					() => true,
					() => hidden++
				);
				return () =>
					h('div', { ref: root }, [h('button'), h('button')]);
			},
		})
	).mount(container);
	buttons = [...host.shadowRoot!.querySelectorAll('button')];
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	delete (fakeBrowser as { dom?: unknown }).dom;
});

const click = (detail = 1, target: Element = buttons[0]) =>
	trusted({
		isTrusted: true,
		detail,
		clientX: 5,
		clientY: 5,
		currentTarget: target,
	} as unknown as MouseEvent);
// The overlay shown for `ms`, sampled every frame.
const wait = (ms = 400) => vi.advanceTimersByTime(ms);

test('a click counts after 300 ms in plain view, not before, not synthetic', () => {
	wait(100);
	expect(click()).toBe(false);
	wait(400);
	expect(click()).toBe(true);
	expect(
		trusted({
			isTrusted: false,
			detail: 1,
			currentTarget: buttons[0],
		} as unknown as MouseEvent)
	).toBe(false);
});

test('a filter on the whole page (dark mode, grayscale) is plain view, unless it changes the opacity or makes it unreadable', () => {
	for (const filter of [
		'invert(1) hue-rotate(180deg)',
		'grayscale(1)',
		'brightness(1.1) contrast(0.9) sepia(0.2)',
	])
		for (const el of [document.documentElement, document.body]) {
			styles.clear();
			styles.set(el, { filter });
			wait();
			expect(click(), filter).toBe(true);
		}
	// On both: each function still once in all.
	styles.set(document.documentElement, { filter: 'invert(1)' });
	styles.set(document.body, { filter: 'hue-rotate(180deg)' });
	wait();
	expect(click()).toBe(true);
	styles.clear();
	// Not one that makes the overlay unreadable along with the page.
	for (const filter of [
		'opacity(0.5)',
		'url("#hide")',
		'brightness(0)',
		'brightness(10)',
		'contrast(0.1)',
		'blur(8px)',
		'invert(0.5)',
		'drop-shadow(rgb(0, 0, 0) 0px 0px 0px) brightness(0)',
		'constructor(1)',
		// Each allowed alone, chained to black or grey.
		'brightness(0.5) brightness(0.5) brightness(0.5)',
		'contrast(0.5) contrast(0.5)',
		'invert(0.25) invert(0.25)',
		'invert(1) hue-rotate(180deg) invert(1)',
	]) {
		styles.set(document.body, { filter });
		wait();
		expect(click(), filter).toBe(false);
	}
	// Split over html and body: still a chain.
	styles.set(document.documentElement, { filter: 'brightness(0.5)' });
	styles.set(document.body, { filter: 'brightness(0.5)' });
	wait();
	expect(click()).toBe(false);
	styles.clear();
	// Anywhere else, any filter still hides (brightness(100) whitens it).
	for (const el of [wrapper, host]) {
		styles.set(el, { filter: 'brightness(100)' });
		wait();
		expect(click()).toBe(false);
		styles.clear();
	}
	// Fading the whole page in: still refused.
	styles.set(document.body, { opacity: '0.9' });
	wait();
	expect(click()).toBe(false);
});

test('a refused click on a hidden overlay is reported for the hint; one too early is not', () => {
	wait(100);
	expect(click()).toBe(false);
	expect(hidden).toBe(0);
	styles.set(wrapper, { opacity: '0' });
	wait();
	expect(click()).toBe(false);
	expect(hidden).toBe(1);
});

test('shrunk, turned, mirrored or skewed by a transform, scale, rotate, translate or zoom: refused; moved or enlarged: plain view', () => {
	for (const style of [
		{ transform: 'matrix(0.707107, 0.707107, -0.707107, 0.707107, 0, 0)' },
		{ transform: 'matrix(-1, 0, 0, 1, 0, 0)' },
		{ transform: 'matrix(1, 0, 0.5, 1, 0, 0)' },
		{ transform: 'matrix(1, 0, 0, -1, 0, 0)' },
		{
			transform:
				'matrix3d(1, 0, 0, 0.002, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)',
		},
		{ rotate: '45deg' },
		{ rotate: 'x 180deg' },
		{ translate: '0px 0px -500px' },
		// A motion path moves and turns it like a transform.
		{ offsetPath: 'path("M 0 0 L 100 100")' },
		{ offsetRotate: '90deg' },
		{ offsetRotate: 'auto 45deg' },
		{ scale: '-1 1' },
		{ transform: 'matrix(0.5, 0, 0, 0.5, 0, 0)' },
		{ transform: 'matrix(1, 0, 0, 0.2, 0, 0)' },
		{
			transform:
				'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -500, 1)',
		},
		{ scale: '0.5' },
		{ zoom: '0.1' },
	]) {
		styles.set(wrapper, style);
		wait();
		expect(click(), JSON.stringify(style)).toBe(false);
	}
	for (const style of [
		{ transform: 'matrix(1, 0, 0, 1, 40, 400)' },
		{ transform: 'matrix(1.5, 0, 0, 1.5, 0, 0)' },
		// The GPU layer trick.
		{
			transform:
				'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)',
		},
		{ rotate: '0deg' },
		{ offsetRotate: 'auto 0deg' },
		{ translate: '40px 400px' },
		{ translate: '40px 400px 0px' },
	]) {
		styles.set(wrapper, style);
		wait();
		expect(click(), JSON.stringify(style)).toBe(true);
	}
});

test('from the keyboard only on the focused button itself', () => {
	wait();
	expect(click(0)).toBe(false);
	buttons[1].focus();
	expect(click(0, buttons[0])).toBe(false);
	expect(click(0, buttons[1])).toBe(true);
});

test("without a way to see the page's closed shadow roots, every click is refused", () => {
	wait();
	expect(click()).toBe(true);
	delete (fakeBrowser as { dom?: unknown }).dom;
	wait();
	expect(click()).toBe(false);
	// Firefox's property: null where there is none.
	Object.defineProperty(Element.prototype, 'openOrClosedShadowRoot', {
		configurable: true,
		get(this: Element) {
			return this.shadowRoot;
		},
	});
	try {
		wait();
		expect(click()).toBe(true);
	} finally {
		delete (Element.prototype as { openOrClosedShadowRoot?: unknown })
			.openOrClosedShadowRoot;
	}
});
