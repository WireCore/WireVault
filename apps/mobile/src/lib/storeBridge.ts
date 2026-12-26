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
	const subscribed = useRef(false);
	const subscribe = useCallback(
		(onChange: () => void) => {
			const stop = watch(
				() => selector(store),
				() => {
					changed.current = {};
					onChange();
				},
				{ flush: 'sync', deep: true }
			);
			// React subscribes after the first render; an object changed in
			// place in between left no trace. A new token makes React's check
			// after subscribing render once more (objects only, a primitive
			// compares itself; only the first time, or an inline selector
			// would loop).
			const value = selector(store);
			if (!subscribed.current && typeof value === 'object' && value)
				changed.current = {};
			subscribed.current = true;
			return stop;
		},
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

/// A number that changes with every change of `selector(store)` down to
/// three levels (a list of maps, their entries, the entries' own fields),
/// and a render with it: the dependency of a `useMemo` over lists and maps
/// that change in place. Not deeper: walking every field of 10 000 items on
/// each change costs memory and time. The items store's entries are raw
/// (`markRaw`) and not walked at all; it replaces an entry when it changes.
/// `selector` stable, as for `useStore`.
export function useStoreVersion<S>(store: S, selector: (s: S) => unknown) {
	const version = useRef(0);
	const subscribe = useCallback(
		(onChange: () => void) =>
			watch(
				() => selector(store),
				() => {
					version.current++;
					onChange();
				},
				{ flush: 'sync', deep: 3 }
			),
		[store, selector]
	);
	return useSyncExternalStore(subscribe, () => version.current);
}
