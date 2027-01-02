import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useSessionStore } from '@wirevault/client/stores/session';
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
	openSubmissions: vi.fn(),
	submissionFile: vi.fn(),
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

import SendDialog from '../components/send/SendDialog.vue';
import SendsView from './SendsView.vue';

beforeEach(() => setActivePinia(createPinia()));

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
			// The frame needs the app's stores; the page is under test.
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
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

test('a waiting submission can be read before it is taken in; the dialog closes after the last', async () => {
	sends.requests = [{ ...REQUEST, pending: 2 }];
	const submission = (id: string) => ({
		id,
		size: 60,
		createdAt: '2026-12-15T10:00:00Z',
	});
	sends.openSubmissions.mockResolvedValue([
		{ submission: submission('t'), text: 'Hallo <b>du</b>' },
		{ submission: submission('f'), fileName: 'vertrag.pdf' },
	]);
	sends.intake.mockReset().mockResolvedValue({ taken: 1, failed: [] });
	const w = mount(SendsView, {
		attachTo: document.body,
		global: {
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
			plugins: [
				createRouter({
					history: createMemoryHistory(),
					routes: [{ path: '/', name: 'home', component: SendsView }],
				}),
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	const all = (id: string) => [
		...document.querySelectorAll<HTMLElement>(`[data-testid=${id}]`),
	];
	await flushPromises();
	await w.get('[data-testid="request-view"]').trigger('click');
	await flushPromises();
	expect(all('submission-text')[0].textContent).toBe('Hallo <b>du</b>');
	expect(all('submission-file')[0].textContent).toBe('vertrag.pdf');
	expect(sends.intake).not.toHaveBeenCalled();

	all('submission-take')[0].click();
	await flushPromises();
	expect(sends.intake).toHaveBeenCalledWith(
		expect.objectContaining({ id: 'r1' }),
		't'
	);
	expect(all('submission')).toHaveLength(1);
	all('submission-discard')[0].click();
	await flushPromises();
	expect(sends.discardSubmission).toHaveBeenLastCalledWith('r1', 'f');
	expect(all('submission')).toHaveLength(0);
	w.unmount();
});

test('without Sends and requests both start cards show; with data the rows say kind, date and views', async () => {
	const mountPage = () => {
		const router = createRouter({
			history: createMemoryHistory(),
			routes: [{ path: '/', name: 'home', component: SendsView }],
		});
		return mount(SendsView, {
			global: {
				stubs: { AppFrame: { template: '<div><slot /></div>' } },
				plugins: [
					router,
					createI18n({
						legacy: false,
						locale: 'en',
						messages: { en },
					}),
				],
			},
		});
	};
	sends.requests = [];
	const empty = mountPage();
	await flushPromises();
	expect(empty.text()).toContain(en.send.emptySendTitle);
	expect(empty.text()).toContain(en.send.emptyRequestTitle);
	expect(empty.find('[data-testid=send-row]').exists()).toBe(false);

	sends.sends = [
		{
			id: 's1',
			kind: 'file',
			size: 100,
			expiresAt: '2027-01-01T00:00:00Z',
			views: 1,
			maxViews: 5,
			password: true,
		},
	] as never;
	const full = mountPage();
	await flushPromises();
	expect(full.text()).not.toContain(en.send.emptySendTitle);
	expect(full.get('[data-testid=send-views]').text()).toBe('1 of 5');
	expect(full.get('[data-testid=send-row]').text()).toContain(
		'with password'
	);
	expect(full.get('[data-testid=send-delete]').attributes('aria-label')).toBe(
		'Delete File'
	);
	sends.sends = [];
});

test('the file choice of a new Send names the limit of the server', async () => {
	useSessionStore().instance = {
		registration: 'closed',
		mail: false,
		sendMaxFileBytes: 25 * 1024 * 1024,
	};
	const w = mount(SendDialog, {
		props: { open: true },
		attachTo: document.body,
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	expect(document.body.textContent).not.toContain('at most 25');
	[...document.querySelectorAll<HTMLElement>('[data-testid=send-mode] *')]
		.findLast((e) => e.textContent?.trim() === en.send.kindFile)!
		.click();
	await flushPromises();
	expect(document.body.textContent).toContain('at most 25 MB');
	w.unmount();
});
