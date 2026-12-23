import { useCallback, useRef, useSyncExternalStore } from 'react';
import { watch } from 'vue';

/// A value of a Pinia store of `packages/client` in a React component: the
/// component renders again when `selector(store)` changes, and only then.
/// Keep `selector` stable (module level or `useCallback`); a new function
/// subscribes anew on every render.
export function useStore<S, T>(store: S, selector: (s: S) => T): T {
	// React compares snapshots with `Object.is`, which misses a list or object
	// changed in place (`push`). For those the snapshot is a token that every
	// change (watched deep) replaces; a primitive is its own snapshot.
	const changed = useRef({});
	const subscribe = useCallback(
		(onChange: () => void) =>
			watch(
				() => selector(store),
				() => {
					changed.current = {};
					onChange();
				},
				{ flush: 'sync', deep: true }
			),
		[store, selector]
	);
	useSyncExternalStore(subscribe, () => {
		const value = selector(store);
		return typeof value === 'object' && value !== null
			? changed.current
			: value;
	});
	return selector(store);
}
