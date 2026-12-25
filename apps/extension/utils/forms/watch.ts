import { shadowRoots } from './detect';

/// When to look for forms again: after the page changed (scripts render
/// forms late), in the document and in its open shadow roots.

const QUIET_MS = 300;
// A page that never stops changing (a ticker, an animation) is still
// looked at.
const MAX_WAIT_MS = 1000;
const OPTIONS = { childList: true, subtree: true };

/// Calls `changed` with the document and its open shadow roots 300 ms after
/// the last change, at the latest 1 s after the first. Shadow roots join as
/// they come with added elements; the returned function looks at the whole
/// page again (at the start, and for a focused `field` no scan found: a
/// shadow root attached to an element already in the page, a field shown by
/// a style change) and calls `changed` now: for one field once, until the
/// page changes again.
export function watchPage(
	doc: Document,
	changed: (roots: (Document | ShadowRoot)[]) => void
) {
	const roots = new Set<Document | ShadowRoot>([doc]);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let first = 0;
	// The fields a rescan looked at since the page last changed, and
	// whether it changed since the last scan.
	let looked = new WeakSet<Element>();
	let dirty = false;
	const observer = new MutationObserver((records) => {
		for (const record of records)
			for (const node of record.addedNodes)
				if (node.nodeType === Node.ELEMENT_NODE) add(node as Element);
		dirty = true;
		const now = Date.now();
		first ||= now;
		clearTimeout(timer);
		timer = setTimeout(
			run,
			Math.max(0, Math.min(QUIET_MS, first + MAX_WAIT_MS - now))
		);
	});
	function add(node: ParentNode) {
		for (const root of shadowRoots(node))
			if (!roots.has(root)) {
				roots.add(root);
				observer.observe(root, OPTIONS);
			}
	}
	function run() {
		clearTimeout(timer);
		first = 0;
		// After a change every field counts again.
		if (dirty) looked = new WeakSet();
		dirty = false;
		for (const root of roots)
			if (root !== doc && !(root as ShadowRoot).host.isConnected)
				roots.delete(root);
		changed([...roots]);
	}
	observer.observe(doc.documentElement, OPTIONS);
	return (field?: Element) => {
		if (field && !dirty && looked.has(field)) return;
		add(doc.documentElement);
		run();
		if (field) looked.add(field);
	};
}
