import { expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { en } from '../locales';

const confirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm,
}));
const REQUEST = {
	id: 'r1',
	vaultId: 'v1',
	privateKey: 'k',
	ownerMeta: null,
	expiresAt: '2027-01-01T00:00:00Z',
	maxSubmissions: 3,
	submissions: 3,
	pending: 3,
	createdAt: '2026-12-15T00:00:00Z',
};
const sends = vi.hoisted(() => ({
	sends: [],
	requests: [] as unknown[],
	owned: new Map(),
	load: vi.fn(async () => {}),
	intake: vi.fn(),
	discardSubmission: vi.fn(async () => {}),
}));
vi.mock('@wirevault/client/stores/sends', () => ({
	useSendsStore: () => sends,
}));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => ({
		vaults: [{ id: 'v1', name: 'Ops', role: 'write' }],
		load: vi.fn(),
	}),
}));

import SendsView from './SendsView.vue';

test('intake reports what failed with its reason, keeps going, and offers to discard it', async () => {
	sends.requests = [REQUEST];
	sends.intake.mockResolvedValue({
		taken: 2,
		failed: [
			{
				id: 'bad',
				createdAt: '2026-12-15T10:00:00Z',
				error: new Error('DECRYPT_FAILED'),
			},
		],
	});
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/', name: 'home', component: SendsView }],
	});
	const w = mount(SendsView, {
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	await w.get('[data-testid="request-intake"]').trigger('click');
	await flushPromises();
	expect(w.get('[data-testid="sends-notice"]').text()).toBe(
		'Taken in: 2, failed: 1. The failed ones stay until you take them in or discard them.'
	);
	expect(w.get('[data-testid="intake-failure"]').text()).toContain(
		en.send.undecryptable
	);
	await w.get('[data-testid="intake-discard"]').trigger('click');
	await flushPromises();
	expect(confirm).toHaveBeenCalled();
	expect(sends.discardSubmission).toHaveBeenCalledWith('r1', 'bad');
	expect(w.find('[data-testid="intake-failure"]').exists()).toBe(false);
});
