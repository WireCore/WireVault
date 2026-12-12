// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import { useItemsStore } from '@wirevault/client/stores/items';
import { i18n } from '../utils/i18n';
import VaultView from '../entrypoints/popup/VaultView.vue';

vi.mock('../utils/vault', () => ({
	lock: vi.fn(),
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
	vi.spyOn(fakeBrowser.tabs, 'query').mockResolvedValue([
		{ url: 'https://bank.example/login' } as Browser.tabs.Tab,
	]);
});

test('items that arrive after the popup opened still put the current page first', async () => {
	const pinia = createPinia();
	setActivePinia(pinia);
	const wrapper = mount(VaultView, {
		props: { server: 'http://localhost:8080', offline: false },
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
		expect(rows[0].find('[data-testid="on-page"]').exists()).toBe(true);
	});
});
