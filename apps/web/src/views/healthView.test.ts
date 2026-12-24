import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { en } from '../locales';

const run = vi.hoisted(() => vi.fn());
const clearExposure = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => ({ value: 'manage' }));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => ({
		vaults: [{ id: 'v', name: 'Ops', role: role.value }],
		items: new Map([
			['a', { item: { title: 'Mail', type: 'login', sections: [] } }],
		]),
		clearExposure,
	}),
}));
const setStaleDays = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/lib/health', () => ({
	staleDays: () => 0,
	setStaleDays,
}));
vi.mock('@wirevault/client/lib/passwordStrength', () => ({}));

import HealthView from './HealthView.vue';
import { useHealthStore } from '@wirevault/client/stores/health';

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
			expiring: [
				{
					itemId: 'a',
					fieldId: 'expiry',
					at: Date.UTC(2026, 11, 31),
					expired: false,
				},
			],
			twoFactor: ['a'],
		};
	});
	health.stale = () => ['a'];
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: HealthView },
			{ path: '/items/:id', name: 'item', component: HealthView },
		],
	});
	const w = mount(HealthView, {
		global: {
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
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
	expect(w.get('[data-testid="count-expiring"]').text()).toBe('1');
	expect(w.get('[data-testid="list-expiring"]').text()).toContain(
		'expires on'
	);
	expect(w.get('[data-testid="count-stale"]').text()).toBe('1');
	expect(w.get('[data-testid="count-twoFactor"]').text()).toBe('1');
	await w.get('[data-testid="stale-period-v"]').setValue('180');
	expect(setStaleDays).toHaveBeenCalledWith('v', 180);
	expect(w.find('[data-testid="health-off"]').exists()).toBe(true);
	await w.get('[data-testid="health-rerun"]').trigger('click');
	expect(run).toHaveBeenCalledTimes(2);
});

const mountHealth = async () => {
	const health = useHealthStore();
	health.run = run.mockImplementation(async () => {
		health.results = {
			leaked: [],
			weak: [],
			reused: [],
			unchecked: 0,
			expiring: [],
			twoFactor: [],
		};
		health.stale = () => [];
	});
	health.exposed = () => [{ vaultId: 'v', itemIds: ['a', 'a2'] }];
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: HealthView },
			{ path: '/items/:id', name: 'item', component: HealthView },
		],
	});
	const w = mount(HealthView, {
		global: {
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	return w;
};

test('"change after exit" lists the items per vault and counts each item', async () => {
	role.value = 'manage';
	const w = await mountHealth();
	expect(w.get('[data-testid="count-exposed"]').text()).toBe('2');
	const group = w.get('[data-testid="exposed-v"]');
	expect(group.text()).toContain('Ops');
	expect(group.get('a').attributes('href')).toBe('/items/a');
});

test('only a manager gets the done button, and it clears the exposure', async () => {
	role.value = 'write';
	const none = await mountHealth();
	expect(none.find('[data-testid="exposed-done-v"]').exists()).toBe(false);
	role.value = 'manage';
	const w = await mountHealth();
	await w.get('[data-testid="exposed-done-v"]').trigger('click');
	await flushPromises();
	expect(clearExposure).toHaveBeenCalledWith('v');
});

test('without findings and without passwords the report says there is nothing to check', async () => {
	role.value = 'write';
	const health = useHealthStore();
	health.exposed = () => [];
	const w = await mountHealth();
	health.exposed = () => [];
	await flushPromises();
	expect(w.get('[data-testid="health-clean"]').text()).toContain(
		en.health.allFine.split(' | ')[0]
	);
	expect(w.get('[data-testid="count-leaked"]').classes()).not.toContain(
		'text-danger'
	);
});
