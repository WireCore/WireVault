// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';

(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const calls: string[] = [];
const platform = { OS: 'android' };
let fail = false;
// Each native call resolves only when the test lets it.
const pending: (() => void)[] = [];
const call = (name: string) => () =>
	new Promise<void>((resolve, reject) => {
		calls.push(name);
		pending.push(() =>
			fail && name === 'prevent' ? reject(new Error('no')) : resolve()
		);
	});
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('expo-screen-capture', () => ({
	preventScreenCaptureAsync: call('prevent'),
	allowScreenCaptureAsync: call('allow'),
	enableAppSwitcherProtectionAsync: call('cover'),
	disableAppSwitcherProtectionAsync: call('uncover'),
}));

const { useProtectedScreen } = await import('./screen');

const flush = () => act(async () => {});

/// Settles the waiting native calls one after another.
async function settle() {
	for (;;) {
		await flush();
		const next = pending.shift();
		if (!next) return;
		await act(async () => next());
	}
}

function mount() {
	const seen: string[] = [];
	function Vault() {
		const state = useProtectedScreen();
		seen.push(state === 'on' ? 'secret' : state);
		return null;
	}
	const root = createRoot(document.createElement('div'));
	act(() => root.render(createElement(Vault)));
	return { seen, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
	calls.length = 0;
	pending.length = 0;
	fail = false;
	platform.OS = 'android';
});

it('shows the content only after the flag is set, and lifts it on leaving', async () => {
	const { seen, unmount } = mount();
	await flush();
	expect(seen).toEqual(['pending']);
	expect(calls).toEqual(['prevent']);
	await settle();
	expect(seen).toEqual(['pending', 'secret']);
	unmount();
	await settle();
	expect(calls).toEqual(['prevent', 'allow']);
});

it('fails closed when the flag cannot be set', async () => {
	fail = true;
	const { seen, unmount } = mount();
	await settle();
	expect(seen).toEqual(['pending', 'failed']);
	unmount();
	await settle();
});

it('keeps the order of quick changes and lifts only after the last screen', async () => {
	const a = mount();
	const b = mount();
	a.unmount();
	await flush();
	// One call at a time: the second waits for the first.
	expect(calls).toEqual(['prevent']);
	await settle();
	expect(calls).toEqual(['prevent', 'prevent']);
	b.unmount();
	await settle();
	expect(calls).toEqual(['prevent', 'prevent', 'allow']);
});

it('covers the app switcher on iOS', async () => {
	platform.OS = 'ios';
	const { unmount } = mount();
	await settle();
	unmount();
	await settle();
	expect(calls).toEqual(['prevent', 'cover', 'allow', 'uncover']);
});
