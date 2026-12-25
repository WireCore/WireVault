// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { beforeAll, expect, test, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { i18n } from '../utils/i18n';
import type { Candidate } from '../utils/candidates';
import inlineMenu, { type View } from '../entrypoints/inline-menu.content';
import InlineMenu from '../components/InlineMenu.vue';

// The click gate is not under test here (test/clickGate.test.ts): every
// click counts, unless a test refuses them as hidden.
const gate = vi.hoisted(() => ({ hidden: false }));
vi.mock('../utils/clickGate', () => ({
	useClickGate:
		(_root: unknown, _shown: unknown, hidden?: () => void) => () => {
			if (gate.hidden) hidden?.();
			return !gate.hidden;
		},
}));

beforeAll(() => {
	// What jsdom lacks.
	window.matchMedia = (() => ({
		matches: false,
		addEventListener: () => {},
		removeEventListener: () => {},
	})) as unknown as typeof window.matchMedia;
});

test('the store build keeps the overlay in a closed shadow root, also on a page that clobbers its name', async () => {
	globalThis.wirevaultMenu = document.createElement(
		'img'
	) as unknown as typeof globalThis.wirevaultMenu;
	inlineMenu.main({ onInvalidated: () => {}, options: {} } as never);
	expect(typeof globalThis.wirevaultMenu).toBe('function');
	const menu = globalThis.wirevaultMenu!({});
	await vi.waitFor(() => expect(menu.host?.isConnected).toBe(true));
	expect(menu.host!.localName).toBe('wirevault-menu');
	expect(menu.host!.shadowRoot).toBe(null);
});

test('one overlay per frame: the autofill script and the passkey relay share it, each with its own events', async () => {
	document.body.innerHTML = '';
	globalThis.wirevaultMenu = undefined;
	// The closed shadow roots, for this test to look into.
	const attach = vi.spyOn(Element.prototype, 'attachShadow');
	const roots = () => attach.mock.results.map((r) => r.value as ShadowRoot);
	inlineMenu.main({ onInvalidated: () => {}, options: {} } as never);
	const autofill = { dismiss: vi.fn() };
	const relay = { passkeyBrowser: vi.fn() };
	const a = globalThis.wirevaultMenu!(autofill);
	const b = globalThis.wirevaultMenu!(relay);
	await vi.waitFor(() => expect(a.host?.isConnected).toBe(true));
	expect(b.host).toBe(a.host);
	expect(document.querySelectorAll('wirevault-menu')).toHaveLength(1);
	expect(roots()).toHaveLength(1);

	b.passkey({ kind: 'get', host: 'bank.example', passkeys: [] });
	a.offer({
		id: 'c1',
		kind: 'save',
		host: 'bank.example',
		user: 'ann',
		sent: 'ann',
		vaults: [{ id: 'p', name: 'Private' }],
		vault: 'p',
	});
	await nextTick();
	const button = (id: string) =>
		roots()[0].querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
	button('passkey-browser').click();
	button('save-dismiss').click();
	expect(relay.passkeyBrowser).toHaveBeenCalledTimes(1);
	expect(autofill.dismiss).toHaveBeenCalledTimes(1);
	vi.restoreAllMocks();
});

const entry = (id: string, downgrade: Candidate['downgrade']): Candidate => ({
	id,
	title: `Title ${id}`,
	user: `${id}@user.test`,
	downgrade,
});

function overlay(candidates: Candidate[] | null) {
	document.body.innerHTML = '<input id="user" />';
	const field = document.getElementById('user') as HTMLInputElement;
	const view = reactive<View>({
		field,
		candidates,
		generate: false,
		hint: null,
		offer: null,
		passkey: null,
		enter: 0,
	});
	const wrapper = mount(InlineMenu, {
		props: { view },
		global: { plugins: [i18n] },
		attachTo: document.body,
	});
	return { view, field, wrapper };
}

test('a regex entry and an address on an http page ask with their own texts', async () => {
	const { wrapper } = overlay([
		entry('re', 'regex'),
		entry('tls', true),
		entry('home', 'http'),
	]);
	const items = wrapper.findAll('[data-testid="menu-item"]');
	await items[0].trigger('click');
	expect(wrapper.find('[data-testid="menu-downgrade"]').text()).toContain(
		'pattern'
	);
	await items[1].trigger('click');
	expect(wrapper.find('[data-testid="menu-downgrade"]').text()).toContain(
		'is for https'
	);
	await items[2].trigger('click');
	expect(wrapper.find('[data-testid="menu-downgrade"]').text()).toContain(
		'unencrypted'
	);
	wrapper.unmount();
});

test('without a match the menu shows only the notice, no empty list', () => {
	const { wrapper } = overlay([]);
	expect(wrapper.find('[data-testid="menu-empty"]').exists()).toBe(true);
	expect(wrapper.find('[data-testid="menu-list"] ul').exists()).toBe(false);
	wrapper.unmount();
});

test('the hint card stays inside the window, like the list', async () => {
	const { view, field, wrapper } = overlay(null);
	const at = (left: number) =>
		(field.getBoundingClientRect = () =>
			({ left, right: left + 300, top: 10, bottom: 30 }) as DOMRect);
	const left = () =>
		(wrapper.find('[data-testid="menu-hint"]').element as HTMLElement).style
			.left;
	at(900);
	view.hint = { field, hints: ['unseen'] };
	await nextTick();
	expect(left()).toBe(`${innerWidth - 368}px`);
	at(-40);
	view.hint = { field, hints: ['copied'] };
	await nextTick();
	expect(left()).toBe('8px');
	wrapper.unmount();
});

test('from the keyboard: into the list on its first entry, arrows between entries, Escape back to the field', async () => {
	const { view, field, wrapper } = overlay([
		entry('a', false),
		entry('b', false),
	]);
	const items = wrapper.findAll('[data-testid="menu-item"]');
	view.enter++;
	await nextTick();
	expect(document.activeElement).toBe(items[0].element);
	await items[0].trigger('keydown', { key: 'ArrowDown' });
	expect(document.activeElement).toBe(items[1].element);
	await items[1].trigger('keydown', { key: 'ArrowUp' });
	expect(document.activeElement).toBe(items[0].element);
	await items[0].trigger('keydown', { key: 'Escape' });
	expect(wrapper.emitted('close')).toHaveLength(1);
	expect(document.activeElement).toBe(field);
	wrapper.unmount();
});

test('a click refused on a hidden overlay says so in the menu', async () => {
	const { wrapper } = overlay([entry('a', false)]);
	expect(wrapper.find('[data-testid="menu-refused"]').exists()).toBe(false);
	gate.hidden = true;
	try {
		await wrapper.find('[data-testid="menu-item"]').trigger('click');
	} finally {
		gate.hidden = false;
	}
	expect(wrapper.emitted('pick')).toBeUndefined();
	expect(wrapper.find('[data-testid="menu-refused"]').text()).toContain(
		'refused'
	);
	wrapper.unmount();
});

test('the generator has its own name, not the list of entries', async () => {
	const { view, wrapper } = overlay(null);
	view.generate = true;
	await nextTick();
	const dialog = wrapper.find('[role="dialog"]');
	expect(dialog.attributes('aria-label')).toBe('Password generator');
	expect(dialog.find('[data-testid="menu-generate"]').exists()).toBe(true);
	wrapper.unmount();
});
