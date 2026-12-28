// @vitest-environment jsdom
import { createPinia, defineStore, setActivePinia } from 'pinia';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { reactive, ref } from 'vue';
import { useStore, useStoreVersion } from './storeBridge';

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const useTestStore = defineStore('test', () => {
	const email = ref<string | null>(null);
	const other = ref(0);
	const items = ref<string[]>([]);
	return { email, other, items };
});
type Store = ReturnType<typeof useTestStore>;

let store: Store;
beforeEach(() => {
	setActivePinia(createPinia());
	store = useTestStore();
});

/// Renders `selector(store)` and counts the renders.
function mount<T>(selector: (s: Store) => T) {
	const seen: T[] = [];
	function Probe() {
		seen.push(useStore(store, selector));
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	return { seen, unmount: () => act(() => root.unmount()) };
}

const selectEmail = (s: Store) => s.email;

it('renders again when the selected value changes', () => {
	const { seen } = mount(selectEmail);
	act(() => void (store.email = 'a@example.com'));
	act(() => store.$patch({ email: 'b@example.com' }));
	expect(seen).toEqual([null, 'a@example.com', 'b@example.com']);
});

it('does not render for a change it did not select', () => {
	const { seen } = mount(selectEmail);
	act(() => void store.other++);
	act(() => void (store.email = null));
	expect(seen).toEqual([null]);
});

it('renders a list changed in place', () => {
	const { seen } = mount((s) => s.items.join(','));
	const list = mount((s) => s.items);
	const renders = list.seen.length;
	act(() => void store.items.push('x'));
	expect(seen).toEqual(['', 'x']);
	// Same array, new render: the component sees the pushed entry.
	expect(list.seen).toHaveLength(renders + 1);
	expect(list.seen.at(-1)).toEqual(['x']);
});

it('stops watching the store on unmount', () => {
	const selector = vi.fn(selectEmail);
	const { unmount } = mount(selector);
	unmount();
	selector.mockClear();
	act(() => void (store.email = 'gone@example.com'));
	expect(selector).not.toHaveBeenCalled();
});

it('catches a list changed between render and subscribe', () => {
	const seen: string[] = [];
	function Probe() {
		seen.push(useStore(store, (s) => s.items).join(','));
		return null;
	}
	let done = false;
	// Renders after Probe and before the effects subscribe it.
	function Writer() {
		if (!done) store.items.push('late');
		done = true;
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() =>
		root.render(
			createElement(
				'div',
				null,
				createElement(Probe),
				createElement(Writer)
			)
		)
	);
	expect(seen.at(-1)).toBe('late');
});

const useMapStore = defineStore('maps', () => {
	const items = ref(
		new Map<
			string,
			{ title: string; item: { sections: { v: string }[] } }
		>()
	);
	return { items };
});
const selectMaps = (s: ReturnType<typeof useMapStore>) => [s.items];

it('counts changes of entries and their fields, not deeper', () => {
	const maps = useMapStore();
	maps.items.set('a', { title: 'A', item: { sections: [{ v: 'x' }] } });
	const seen: number[] = [];
	function Probe() {
		seen.push(useStoreVersion(maps, selectMaps));
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	const last = () => seen[seen.length - 1];
	const start = last();
	// A replaced entry (the items store's way) and an entry's own field.
	act(() => {
		maps.items.set('b', { title: 'B', item: { sections: [{ v: 'y' }] } });
	});
	expect(last()).toBe(start + 1);
	act(() => void (maps.items.get('a')!.title = 'A2'));
	expect(last()).toBe(start + 2);
	// Deep inside an entry: not watched.
	act(() => void (maps.items.get('a')!.item.sections[0].v = 'z'));
	expect(last()).toBe(start + 2);
	act(() => root.unmount());
});

it('walks only the list that changed, of a list of selectors', () => {
	const pair = reactive({
		a: new Map([['x', { n: 1 }]]),
		b: new Map([['y', { n: 1 }]]),
	});
	const a = vi.fn((s: typeof pair) => s.a);
	const b = vi.fn((s: typeof pair) => s.b);
	const selectors = [a, b];
	const seen: number[] = [];
	function Probe() {
		seen.push(useStoreVersion(pair, selectors));
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Probe)));
	const start = seen.at(-1)!;
	a.mockClear();
	b.mockClear();
	act(() => void (pair.b = new Map([['z', { n: 1 }]])));
	expect(seen.at(-1)).toBe(start + 1);
	expect(a).not.toHaveBeenCalled();
	expect(b).toHaveBeenCalledTimes(1);
	// An entry's own field still counts.
	act(() => void (pair.a.get('x')!.n = 2));
	expect(seen.at(-1)).toBe(start + 2);
	act(() => root.unmount());
	a.mockClear();
	act(() => void (pair.a = new Map()));
	expect(a).not.toHaveBeenCalled();
});
