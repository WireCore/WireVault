import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';

const run = vi.hoisted(() => vi.fn());
vi.mock('../stores/items', () => ({
	useItemsStore: () => ({
		vaults: [{ id: 'v' }],
		items: new Map([['a', { item: { title: 'Mail' } }]]),
	}),
}));
vi.mock('../lib/health', () => ({}));
vi.mock('../lib/passwordStrength', () => ({}));

import HealthView from './HealthView.vue';
import { useHealthStore } from '../stores/health';

beforeEach(() => setActivePinia(createPinia()));

test('shows the three counts, links to the items and the B-OFF note', async () => {
	const health = useHealthStore();
	health.run = run.mockImplementation(async () => {
		health.disabled = true;
		health.results = {
			leaked: [{ itemId: 'a', fieldId: 'password', count: 3 }],
			weak: ['a'],
			reused: [],
			unchecked: 0,
		};
	});
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: HealthView },
			{ path: '/items/:id', name: 'item', component: HealthView },
		],
	});
	const w = mount(HealthView, {
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	expect(w.get('[data-testid="count-leaked"]').text()).toBe('1');
	expect(w.get('[data-testid="count-weak"]').text()).toBe('1');
	expect(w.get('[data-testid="count-reused"]').text()).toBe('0');
	expect(w.get('[data-testid="list-weak"] a').attributes('href')).toBe(
		'/items/a'
	);
	expect(w.find('[data-testid="health-off"]').exists()).toBe(true);
	await w.get('[data-testid="health-rerun"]').trigger('click');
	expect(run).toHaveBeenCalledTimes(2);
});
