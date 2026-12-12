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
/// page again (at the start, and for a focused field no scan found: a
/// shadow root attached to an element already in the page) and calls
/// `changed` now.
export function watchPage(
	doc: Document,
	changed: (roots: (Document | ShadowRoot)[]) => void
) {
	const roots = new Set<Document | ShadowRoot>([doc]);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let first = 0;
	const observer = new MutationObserver((records) => {
		for (const record of records)
			for (const node of record.addedNodes)
				if (node.nodeType === Node.ELEMENT_NODE) add(node as Element);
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
		for (const root of roots)
			if (root !== doc && !(root as ShadowRoot).host.isConnected)
				roots.delete(root);
		changed([...roots]);
	}
	observer.observe(doc.documentElement, OPTIONS);
	return () => {
		add(doc.documentElement);
		run();
	};
}
