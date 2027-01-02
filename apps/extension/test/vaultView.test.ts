// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { useItemsStore } from '@wirevault/client/stores/items';
import { i18n } from '../utils/i18n';
import { passkeysOff, passkeysOn } from '../utils/passkeys';
import * as never from '../utils/never';
import { neverHosts } from '../utils/never';
import ItemFields from '@wirevault/ui/ItemFields.vue';
import VaultView from '../entrypoints/popup/VaultView.vue';
import { idbItem, resetIdb } from './idbMemory';

vi.mock('../utils/idb', () => import('./idbMemory'));

vi.mock('../utils/vault', () => ({
	urlMatches: vi.fn(async (value: string, _mode: string, page: string) =>
		page.startsWith(value)
	),
}));

const login = (id: string, title: string, url: string): DecryptedItem => ({
	id,
	vaultId: 'v1',
	revision: 1,
	deletedAt: null,
	updatedAt: '2026-12-12T00:00:00Z',
	item: {
		type: 'login',
		templateVersion: 1,
		title,
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					{
						id: 'url',
						type: 'url',
						role: null,
						label: null,
						value: url,
					},
				],
			},
		],
	},
});

beforeEach(() => {
	fakeBrowser.reset();
	resetIdb();
	vi.spyOn(fakeBrowser.tabs, 'query').mockResolvedValue([
		{ url: 'https://bank.example/login' } as Browser.tabs.Tab,
	] as never);
});

test('items that arrive after the popup opened still put the current page first', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: false,
		},
		global: { plugins: [pinia, i18n] },
	});
	await flushPromises();
	// The sync finishes after the view mounted (App.vue loads after unlock).
	useItemsStore().items = new Map([
		['a', login('a', 'Alpha', 'https://alpha.example')],
		['b', login('b', 'Bank', 'https://bank.example')],
	]);
	await vi.waitFor(async () => {
		await flushPromises();
		const rows = wrapper.findAll('[data-testid="item"]');
		expect(rows.map((r) => r.text())).toEqual([
			expect.stringContaining('Bank'),
			expect.stringContaining('Alpha'),
		]);
		expect(wrapper.find('[data-testid="on-page"]').text()).toBe(
			'bank.example'
		);
	});
});

test('the sites that never ask to save are listed and can be taken off', async () => {
	await idbItem<string[]>('never').setValue(['bank.example', 'shop.test']);
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: true,
		},
		global: { plugins: [pinia, i18n] },
	});
	const hosts = () =>
		wrapper.findAll('[data-testid="never-host"]').map((h) => h.text());
	await vi.waitFor(async () => {
		await flushPromises();
		expect(hosts()).toEqual(['bank.example', 'shop.test']);
	});
	await wrapper.find('[data-testid="never-remove"]').trigger('click');
	await flushPromises();
	expect(hosts()).toEqual(['shop.test']);
	expect(await neverHosts()).toEqual(['shop.test']);
});

test('passkeys with WireVault: on by default, switched off here, and the sites switched off are listed', async () => {
	await idbItem<string[]>('passkeysOff').setValue(['bank.example']);
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: true,
		},
		global: { plugins: [pinia, i18n] },
	});
	const input = () =>
		wrapper.find<HTMLInputElement>('input[data-testid="passkeys-on"]');
	await vi.waitFor(async () => {
		await flushPromises();
		expect(wrapper.find('[data-testid="passkeys-off-host"]').text()).toBe(
			'bank.example'
		);
	});
	expect(input().element.checked).toBe(true);
	await input().trigger('click');
	await vi.waitFor(async () => {
		await flushPromises();
		expect(await passkeysOn()).toBe(false);
	});
	await wrapper.find('[data-testid="passkeys-off-remove"]').trigger('click');
	await flushPromises();
	expect(wrapper.find('[data-testid="passkeys-off-host"]').exists()).toBe(
		false
	);
	expect(await passkeysOff()).toEqual([]);
});

test('a copy in the popup schedules emptying the clipboard in 30 s', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	useItemsStore().items = new Map([
		['b', login('b', 'Bank', 'https://bank.example')],
	]);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: false,
		},
		global: { plugins: [pinia, i18n], stubs: { ItemFields: true } },
	});
	await flushPromises();
	await wrapper.find('[data-testid="item"]').trigger('click');
	expect(await fakeBrowser.alarms.get('clipboard')).toBeUndefined();
	wrapper.findComponent(ItemFields).vm.$emit('copied');
	await flushPromises();
	expect(
		(await fakeBrowser.alarms.get('clipboard'))?.scheduledTime
	).toBeCloseTo(Date.now() + 30_000, -3);
});

test('an item saved into the list later is matched against the page too', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	const items = useItemsStore();
	items.items = new Map([
		['a', login('a', 'Alpha', 'https://alpha.example')],
	]);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: false,
		},
		global: { plugins: [pinia, i18n] },
	});
	await flushPromises();
	// A write changes the map in place (items.save).
	items.items.set('b', login('b', 'Bank', 'https://bank.example'));
	await vi.waitFor(async () => {
		await flushPromises();
		const rows = wrapper.findAll('[data-testid="item"]');
		expect(rows[0].text()).toContain('Bank');
		expect(wrapper.find('[data-testid="on-page"]').text()).toBe(
			'bank.example'
		);
	});
});

test('the never list says when it cannot be read or changed', async () => {
	await idbItem<string[]>('never').setValue(['bank.example']);
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: true,
		},
		global: { plugins: [pinia, i18n] },
	});
	await vi.waitFor(async () => {
		await flushPromises();
		expect(wrapper.find('[data-testid="never-host"]').exists()).toBe(true);
	});
	const remove = vi
		.spyOn(never, 'askAgain')
		.mockRejectedValueOnce(new Error('IndexedDB'));
	await wrapper.find('[data-testid="never-remove"]').trigger('click');
	await flushPromises();
	expect(remove).toHaveBeenCalledWith('bank.example');
	expect(wrapper.find('[data-testid="never-error"]').text()).toContain(
		'could not'
	);
	expect(wrapper.find('[data-testid="never-host"]').text()).toBe(
		'bank.example'
	);
	remove.mockRestore();

	const read = vi
		.spyOn(never, 'neverHosts')
		.mockRejectedValueOnce(new Error('IndexedDB'));
	const again = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: true,
		},
		global: { plugins: [pinia, i18n] },
	});
	await vi.waitFor(async () => {
		await flushPromises();
		expect(again.find('[data-testid="never-error"]').exists()).toBe(true);
	});
	// The rest of the settings still loads.
	expect(
		again.find<HTMLInputElement>('input[data-testid="passkeys-on"]').element
			.checked
	).toBe(true);
	read.mockRestore();
});

test('an item lists its attachments by name and size, without download; the web app opens the item', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	const create = vi.spyOn(fakeBrowser.tabs, 'create');
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: false,
		},
		global: { plugins: [pinia, i18n] },
	});
	const items = useItemsStore();
	items.items = new Map([
		['a', login('a', 'Alpha', 'https://alpha.example')],
	]);
	items.attachments = new Map([
		[
			'a',
			[
				{
					id: 'x',
					createdAt: '2026-12-15T00:00:00Z',
					name: 'deploy.pem',
					size: 2048,
					mime: 'text/plain',
					sealed: { size: 2088, meta: 'm', itemKeyVersion: 1 },
				},
			],
		],
	]);
	await flushPromises();
	await wrapper.find('[data-testid="item"]').trigger('click');
	const rows = wrapper.findAll('[data-testid="attachment"]');
	expect(rows.map((r) => r.text())).toEqual([
		expect.stringMatching(/deploy\.pem\s*2 kB/),
	]);
	expect(wrapper.find('[data-testid="attachments"] button').exists()).toBe(
		false
	);
	const open = wrapper
		.findAll('button')
		.filter((b) => b.text() === 'Open in WireVault')
		.at(-1)!;
	await open.trigger('click');
	expect(create).toHaveBeenCalledWith({
		url: 'http://localhost:8080/items/a',
	});
});

test('the settings open even while an item is shown', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	useItemsStore().items = new Map([
		['a', login('a', 'Alpha', 'https://alpha.example')],
	]);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: false,
		},
		global: { plugins: [pinia, i18n] },
	});
	await flushPromises();
	await wrapper.find('[data-testid="item"]').trigger('click');
	expect(wrapper.find('[data-testid="item-detail"]').exists()).toBe(true);
	await wrapper.setProps({ settings: true });
	expect(wrapper.find('[data-testid="auto-lock"]').exists()).toBe(true);
	expect(wrapper.find('[data-testid="item-detail"]').exists()).toBe(false);
});

// That it breaks inside the popup is checked where it is laid out: e2e/vault.spec.ts.
test('a long title without spaces carries its full text', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(VaultView, {
		props: {
			server: 'http://localhost:8080',
			offline: false,
			settings: false,
		},
		global: { plugins: [pinia, i18n] },
	});
	const long = 'x'.repeat(200);
	useItemsStore().items = new Map([
		['a', login('a', long, 'https://alpha.example')],
	]);
	await flushPromises();
	await wrapper.find('[data-testid="item"]').trigger('click');
	const heading = wrapper.find('h2');
	expect(heading.text()).toBe(long);
	expect(heading.attributes('title')).toBe(long);
});
