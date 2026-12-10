import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import en from '../locales/en.json';

const orgApi = vi.hoisted(() => ({ listMembers: vi.fn() }));
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/teamApi', () => ({ listTeamMembers: vi.fn() }));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('../lib/keysApi', () => ({}));
const recoveryApi = vi.hoisted(() => ({ listRequests: vi.fn() }));
vi.mock('../lib/recoveryApi', () => recoveryApi);
vi.mock('../crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn(), fingerprint: vi.fn(async () => 'aa') },
}));

import OrgView from './OrgView.vue';
import { useItemsStore } from '../stores/items';
import { useOrgsStore } from '../stores/orgs';
import { useSessionStore } from '../stores/session';
import { useTeamsStore } from '../stores/teams';

const org = (role: string, stale = false) => ({
	id: 'o1',
	name: 'Acme',
	slug: 'acme',
	role,
	policy: { adminsSeeAllVaults: false },
	orgKey: { keyId: 1, publicKey: 'AAAA', stale, grant: null },
	membership: { memberId: 'm1', key: null },
	teams: [],
	pendingKeyRequests: 0,
	status: 'ready',
});

async function mountOrg(role: string, stale = false) {
	useOrgsStore();
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [org(role, stale)],
	});
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/orgs', name: 'orgs', component: OrgView },
			{ path: '/orgs/:orgId', name: 'org', component: OrgView },
		],
	});
	await router.push('/orgs/o1');
	const w = mount(OrgView, {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
		},
	});
	await flushPromises();
	return w;
}

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	document.body.innerHTML = '';
	useSessionStore().user = { id: 'u1', email: 'a@b.c', instanceRole: 'user' };
	useItemsStore().load = vi.fn().mockResolvedValue(undefined);
	useTeamsStore().teams = vi.fn(() => [
		{
			id: 't1',
			name: 'Ops',
			kind: 'custom',
			isMember: true,
			key: null,
			orgId: 'o1',
			status: 'ready',
		},
	]) as never;
	orgApi.listMembers.mockResolvedValue([]);
});

test.each(['owner', 'admin', 'member'])(
	'the teams tab is there for %s and shows the teams',
	async (role) => {
		const w = await mountOrg(role);
		const tab = [...document.body.querySelectorAll('[role=tab]')].find(
			(e) => e.textContent?.trim() === en.orgs.tabTeams
		) as HTMLElement;
		expect(tab).toBeTruthy();
		tab.click();
		await flushPromises();
		expect(document.body.textContent).toContain('Ops');
		w.unmount();
	}
);

test('a stale org key shows the rotation as pending', async () => {
	const w = await mountOrg('admin', true);
	expect(
		document.body.querySelector('[data-testid="rotation-status"]')
			?.textContent
	).toBe(en.rotation.pending);
	w.unmount();
});

test('recovery approval is offered only to managers with the opened org key', async () => {
	recoveryApi.listRequests.mockResolvedValue([]);
	const shown = () =>
		!!document.body.querySelector('[data-testid="recovery-requests"]');
	for (const [role, handle] of [
		['admin', undefined],
		['member', 7],
	] as const) {
		useOrgsStore().orgKeyHandle = vi.fn(() => handle);
		const w = await mountOrg(role);
		expect(shown()).toBe(false);
		w.unmount();
	}
	expect(recoveryApi.listRequests).not.toHaveBeenCalled();

	useOrgsStore().orgKeyHandle = vi.fn(() => 7);
	const w = await mountOrg('owner');
	expect(shown()).toBe(true);
	expect(recoveryApi.listRequests).toHaveBeenCalledWith('o1');
	w.unmount();
});
