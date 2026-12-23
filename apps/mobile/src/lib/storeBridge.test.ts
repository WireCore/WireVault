// @vitest-environment jsdom
import { createPinia, defineStore, setActivePinia } from 'pinia';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useStore } from './storeBridge';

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
	act(() => void store.items.push('x'));
	expect(seen).toEqual(['', 'x']);
	// Same array, new render: the component sees the pushed entry.
	expect(list.seen).toHaveLength(2);
	expect(list.seen[1]).toEqual(['x']);
});

it('stops watching the store on unmount', () => {
	const selector = vi.fn(selectEmail);
	const { unmount } = mount(selector);
	unmount();
	selector.mockClear();
	act(() => void (store.email = 'gone@example.com'));
	expect(selector).not.toHaveBeenCalled();
});
