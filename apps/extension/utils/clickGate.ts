import { onBeforeUnmount, watch, type Ref } from 'vue';

/// The overlay's click gate (InlineMenu, SaveDialog): which clicks on its
/// buttons are the user's own, on the overlay as it is shown.

// Shrunk below its size, turned, mirrored or skewed (a speck, or a button
// upside down under a page's own): the computed transform may only move and
// enlarge the overlay, and so may the separate scale, rotate and translate
// properties (a move along z, under a parent's perspective, shrinks it);
// no motion path (`offset-path`, `offset-rotate`). What does not parse
// counts as altered.
function distorts(s: CSSStyleDeclaration) {
	const off = (x: number) => !(Math.abs(x) <= 1e-6);
	const below = (x: number) => !(x >= 1 - 1e-6);
	const m = /^matrix(3d)?\((.+)\)$/.exec(s.transform ?? '');
	const n = m?.[2].split(',').map(Number) ?? [];
	const [a, b, c, d] = m?.[1] ? [n[0], n[1], n[4], n[5]] : n;
	const matrix =
		!!m &&
		(below(a) ||
			below(d) ||
			off(b) ||
			off(c) ||
			(!!m[1] &&
				([2, 3, 6, 7, 8, 9, 11, 14].some((i) => off(n.at(i) ?? NaN)) ||
					off(n[15] - 1))));
	const values = (value: string | undefined) =>
		value && value !== 'none' ? value.split(' ') : [];
	// The angle comes last (after an axis), the move along z third.
	const angle = values(s.rotate).at(-1);
	const z = values(s.translate)[2];
	return (
		matrix ||
		values(s.scale).some((x) => below(Number(x))) ||
		(angle !== undefined && off(parseFloat(angle))) ||
		(z !== undefined && off(parseFloat(z))) ||
		(s.offsetPath || 'none') !== 'none' ||
		!['', 'auto', 'auto 0deg'].includes(s.offsetRotate ?? '') ||
		below(Number(s.zoom || 1))
	);
}
// Filters on the whole page that keep the overlay readable (Dark Reader,
// grayscale): not one that blacks, whitens, greys or blurs it out. Each at
// most once (on html and body together): a chain of allowed steps would.
const LEGIBLE = new Map<string, (x: number) => boolean>([
	['grayscale', () => true],
	['sepia', () => true],
	['saturate', () => true],
	['hue-rotate', () => true],
	['invert', (x) => Math.abs(x - 0.5) >= 0.25],
	['brightness', (x) => x >= 0.5 && x <= 2],
	['contrast', (x) => x >= 0.5 && x <= 2],
]);
function legible(filter: string) {
	const parts = filter.trim().split(/\s+(?=[a-z-]+\()/);
	const names = new Set(parts.map((part) => /^[a-z-]+/.exec(part)?.[0]));
	return (
		names.size === parts.length &&
		parts.every((part) => {
			const f = /^([a-z-]+)\(([^()]*)\)$/.exec(part);
			const ok = f && LEGIBLE.get(f[1]);
			if (!ok) return false;
			const arg = f[2].trim();
			return ok(
				arg ? parseFloat(arg) / (arg.endsWith('%') ? 100 : 1) : 1
			);
		})
	);
}
// The page's filters: html's and, for body, both together.
function pageFilter(el: Element, own: string) {
	if (el !== document.body) return own;
	const html = getComputedStyle(document.documentElement).filter;
	return html === 'none' ? own : `${html} ${own}`;
}
// Hides nothing of the overlay: the page can style the host element and
// its ancestors (or move it) to lure clicks onto an invisible overlay. Only
// on the whole page (html, body) a readable filter is plain view; it
// changes the page as much as the overlay.
function plain(el: Element) {
	const s = getComputedStyle(el);
	const page = el === document.documentElement || el === document.body;
	return (
		s.opacity === '1' &&
		s.visibility === 'visible' &&
		(s.filter === 'none' || (page && legible(pageFilter(el, s.filter)))) &&
		s.clipPath === 'none' &&
		s.maskImage === 'none' &&
		s.mixBlendMode === 'normal' &&
		!distorts(s)
	);
}
// A page element's shadow root, a closed one too (content scripts may
// see it: Chrome's `dom` API, Firefox's property, null where there is
// none). Neither there: it throws, the overlay does not count as shown.
function shadowOf(el: Element): ShadowRoot | null {
	if (el.shadowRoot) return el.shadowRoot;
	const chrome = browser.dom?.openOrClosedShadowRoot;
	if (chrome) return chrome(el as HTMLElement) ?? null;
	const firefox = (el as { openOrClosedShadowRoot?: ShadowRoot | null })
		.openOrClosedShadowRoot;
	if (firefox === undefined) throw new Error('closed shadow roots unseen');
	return firefox;
}
// One step up the flat tree, as the overlay is drawn: into the slot of
// a page's shadow host, out of a shadow root to its host. Not slotted
// anywhere: not drawn (checkVisibility says so).
function up(el: Element): Element | null {
	const parent = el.parentElement;
	const shadow = parent && shadowOf(parent);
	if (shadow)
		return (
			[...shadow.querySelectorAll('slot')].find((slot) =>
				slot.assignedElements().includes(el)
			) ?? null
		);
	return parent ?? (el.getRootNode() as Partial<ShadowRoot>).host ?? null;
}
function inPlainView(host: Element) {
	if (
		host.checkVisibility?.({
			opacityProperty: true,
			visibilityProperty: true,
		}) === false
	)
		return false;
	try {
		for (let at: Element | null = host; at; at = up(at))
			if (!plain(at)) return false;
	} catch {
		return false;
	}
	return true;
}

/// `trusted(event)` for the buttons under `root` while `shown()`;
/// `hidden()` when it refused the user's click because the page hides or
/// alters the overlay (a hint, not a way around).
export function useClickGate(
	root: Ref<HTMLElement | null>,
	shown: () => unknown,
	hidden?: () => void
) {
	const ownRoot = () => root.value?.getRootNode() as ShadowRoot | undefined;

	// Since when the overlay has been in plain view and unmoved: sampled
	// every frame while it is shown, so a page cannot reveal it or move it
	// under the cursor just before a click.
	let since = 0;
	let drawn = '';
	let frame = 0;
	const place = () =>
		[...(root.value?.querySelectorAll('button') ?? [])]
			.map((b) => {
				const r = b.getBoundingClientRect();
				return `${r.x},${r.y},${r.width},${r.height}`;
			})
			.join(';');
	function sample() {
		const host = ownRoot()?.host;
		const now = place();
		if (!host || !inPlainView(host) || now !== drawn)
			since = performance.now();
		drawn = now;
		if (shown()) frame = requestAnimationFrame(sample);
	}
	watch(
		shown,
		(on) => {
			cancelAnimationFrame(frame);
			since = performance.now();
			if (on) frame = requestAnimationFrame(sample);
		},
		{ immediate: true }
	);
	onBeforeUnmount(() => cancelAnimationFrame(frame));

	// Only the user's own clicks on the overlay as it is shown count: a
	// trusted event (page scripts cannot reach a closed shadow root, and
	// synthetic events do not count either), after 300 ms in plain view at
	// the same place, nothing that makes it transparent, and on top at the
	// click; from the keyboard (Enter, Space: no pointer) at the button's
	// middle, with the focus on that button.
	// shortcut: an element with `pointer-events: none` over the overlay is
	// not seen (accepted for Phase 3); an extension-origin iframe would be.
	return function trusted(event: MouseEvent) {
		const host = ownRoot()?.host;
		if (!event.isTrusted || !host) return false;
		if (!inPlainView(host)) {
			hidden?.();
			return false;
		}
		// Moved since the last frame: the click came first.
		if (performance.now() - since < 300 || place() !== drawn) return false;
		const keyboard = event.detail === 0;
		if (keyboard && ownRoot()?.activeElement !== event.currentTarget)
			return false;
		const r = (event.currentTarget as Element).getBoundingClientRect();
		const [x, y] = keyboard
			? [r.left + r.width / 2, r.top + r.height / 2]
			: [event.clientX, event.clientY];
		return document.elementsFromPoint(x, y)[0] === host;
	};
}
