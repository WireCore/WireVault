import { onBeforeUnmount, watch, type Ref } from 'vue';

/// The overlay's click gate (InlineMenu, SaveDialog): which clicks on its
/// buttons are the user's own, on the overlay as it is shown.

// Hides nothing of the overlay: the page can style the host element and
// its ancestors (or move it) to lure clicks onto an invisible overlay.
function plain(el: Element) {
	const s = getComputedStyle(el);
	return (
		s.opacity === '1' &&
		s.visibility === 'visible' &&
		s.filter === 'none' &&
		s.clipPath === 'none' &&
		s.maskImage === 'none' &&
		s.mixBlendMode === 'normal'
	);
}
// A page element's shadow root, a closed one too (content scripts may
// see it: Chrome's `dom` API, Firefox's property).
function shadowOf(el: Element): ShadowRoot | null {
	try {
		return (
			el.shadowRoot ??
			browser.dom?.openOrClosedShadowRoot?.(el as HTMLElement) ??
			(el as { openOrClosedShadowRoot?: ShadowRoot | null })
				.openOrClosedShadowRoot ??
			null
		);
	} catch {
		return null;
	}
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
	for (let at: Element | null = host; at; at = up(at))
		if (!plain(at)) return false;
	return true;
}

/// `trusted(event)` for the buttons under `root` while `shown()`.
export function useClickGate(
	root: Ref<HTMLElement | null>,
	shown: () => unknown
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
	// middle, with the focus in the overlay.
	// shortcut: an element with `pointer-events: none` over the overlay is
	// not seen (accepted for Phase 3); an extension-origin iframe would be.
	return function trusted(event: MouseEvent) {
		const host = ownRoot()?.host;
		// Moved since the last frame: the click came first.
		if (
			!event.isTrusted ||
			!host ||
			performance.now() - since < 300 ||
			place() !== drawn
		)
			return false;
		if (!inPlainView(host)) return false;
		const keyboard = event.detail === 0;
		if (keyboard && !ownRoot()?.activeElement) return false;
		const r = (event.currentTarget as Element).getBoundingClientRect();
		const [x, y] = keyboard
			? [r.left + r.width / 2, r.top + r.height / 2]
			: [event.clientX, event.clientY];
		return document.elementsFromPoint(x, y)[0] === host;
	};
}
