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
/// that change in place. Not deeper: the items store replaces an entry when
/// it changes, and walking every field of 10 000 items on each change costs
/// memory and time. For the same reason a list of selectors, one per map, is
/// better than one selector for all: a load replaces the maps one by one,
/// and only the replaced one is walked again. `selector` stable, as for
/// `useStore`.
export function useStoreVersion<S>(
	store: S,
	selector: ((s: S) => unknown) | ((s: S) => unknown)[]
) {
	const version = useRef(0);
	const subscribe = useCallback(
		(onChange: () => void) => {
			const list = Array.isArray(selector);
			const stops = (list ? selector : [selector]).map((select) =>
				watch(
					() => select(store),
					() => {
						version.current++;
						onChange();
					},
					// The list of selectors is the first level.
					{ flush: 'sync', deep: list ? 2 : 3 }
				)
			);
			return () => stops.forEach((stop) => stop());
		},
		[store, selector]
	);
	return useSyncExternalStore(subscribe, () => version.current);
}
