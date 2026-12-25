import { beforeEach, expect, test, vi, type Mock } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { h } from 'vue';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { en } from '../locales';

// The desktop app shows these pages too. What needs a fresh cookie session
// or `/api/auth` opens the web app there instead.

const orgApi = vi.hoisted(() => ({
	listMembers: vi.fn(),
	getProvisioner: vi.fn(),
}));
vi.mock('@wirevault/client/lib/orgApi', () => orgApi);
vi.mock('@wirevault/client/lib/teamApi', () => ({
	listTeams: vi.fn(),
	listTeamMembers: vi.fn(),
}));
const recoveryApi = vi.hoisted(() => ({ listRequests: vi.fn() }));
vi.mock('@wirevault/client/lib/recoveryApi', () => recoveryApi);
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn(), fingerprint: vi.fn(async () => 'aa') },
}));

import UnlockView from './UnlockView.vue';
import OrgsView from './OrgsView.vue';
import OrgView from './OrgView.vue';
import VaultView from './VaultView.vue';
import LockedVaults from '../components/vault/LockedVaults.vue';
import { appHostKey, type AppHost } from '../host';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useTeamsStore } from '@wirevault/client/stores/teams';
import { useVaultStore } from '@wirevault/client/stores/vault';

const page = { template: '<div />' };
let host: AppHost;
let openWebApp: Mock<(path: string) => void>;

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	document.body.innerHTML = '';
	openWebApp = vi.fn();
	host = { kind: 'desktop', signOut: vi.fn(), openWebApp };
	useSessionStore().user = { id: 'u1', email: '' };
	useItemsStore().load = vi.fn().mockResolvedValue(undefined);
	useTeamsStore().teams = vi.fn(() => []);
	orgApi.listMembers.mockResolvedValue([]);
});

// Only the desktop app's routes: a link to any other page would throw.
async function mountPage(view: object, url: string, provided = true) {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: page },
			{ path: '/unlock', name: 'unlock', component: view },
			{ path: '/orgs', name: 'orgs', component: view },
			{ path: '/orgs/:orgId', name: 'org', component: view },
			...(provided
				? []
				: [{ path: '/recover', name: 'recover', component: page }]),
		],
	});
	await router.push(url);
	const wrapper = mount(view, {
		attachTo: document.body,
		global: {
			stubs: { AppFrame: { template: '<div><slot /></div>' } },
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			provide: provided ? { [appHostKey as symbol]: host } : {},
		},
	});
	await flushPromises();
	return wrapper;
}

const has = (id: string) =>
	!!document.body.querySelector(`[data-testid="${id}"]`);
const opens = () =>
	[...document.body.querySelectorAll('[data-testid="open-web-app"]')].map(
		(e) => e.textContent?.trim()
	);
async function click(label: string) {
	(
		[...document.body.querySelectorAll('button, [role=tab]')].find(
			(e) => e.textContent?.trim() === label
		) as HTMLElement
	).click();
	await flushPromises();
}

test('unlock: the forgotten master password opens the recovery in the web app', async () => {
	await mountPage(UnlockView, '/unlock');
	expect(opens()).toEqual([en.vault.forgot]);
	await click(en.vault.forgot);
	expect(openWebApp).toHaveBeenCalledWith('/recover');
});

test('unlock: the host may add to the page (the Windows Hello button of the desktop app)', async () => {
	host.unlockExtra = {
		render: () => h('p', { 'data-testid': 'unlock-extra' }, 'extra'),
	};
	await mountPage(UnlockView, '/unlock');
	expect(has('unlock-extra')).toBe(true);
});

test('unlock in the web app keeps the link to the recovery page', async () => {
	const w = await mountPage(UnlockView, '/unlock', false);
	expect(opens()).toEqual([]);
	expect(w.find('a').text()).toBe(en.vault.forgot);
});

test('orgs: a new organisation is created in the web app', async () => {
	await mountPage(OrgsView, '/orgs');
	expect(has('org-create')).toBe(false);
	expect(document.body.textContent).toContain(en.host.orgCreate);
	await click(en.host.openWebApp);
	expect(openWebApp).toHaveBeenCalledWith('/orgs');
});

test('org: members, invitations, policies, leaving and recovery approval go to the web app', async () => {
	useSessionStore().instance = { registration: 'open', mail: true };
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [
			{
				id: 'o1',
				name: 'Acme',
				role: 'owner',
				policy: { adminsSeeAllVaults: true, recoveryEnabled: true },
				orgKey: { keyId: 1, publicKey: 'AAAA', stale: false },
				membership: { memberId: 'm1', key: null },
				teams: [],
				status: 'ready',
			},
		],
	});
	useOrgsStore().orgKeyHandle = vi.fn(() => 7);
	orgApi.listMembers.mockResolvedValue([
		{
			memberId: 'm2',
			userId: 'u2',
			name: 'Bob',
			email: 'bob@x.y',
			role: 'member',
			key: { keyId: 1, publicKey: 'AAAA', stale: false },
			orgKeyGranted: true,
			recovery: true,
			service: false,
		},
	]);
	recoveryApi.listRequests.mockResolvedValue([
		{
			id: 'r1',
			memberId: 'm2',
			userId: 'u2',
			name: 'Bob',
			email: 'bob@x.y',
			createdAt: '2026-12-01T00:00:00Z',
			userKey: { keyId: 2, publicKey: 'AAAA' },
		},
	]);
	vi.spyOn(useVaultStore(), 'withProof').mockImplementation((f) => f());
	await mountPage(OrgView, '/orgs/o1');

	expect(has('invite-open')).toBe(false);
	expect(document.body.textContent).toContain('bob@x.y');
	expect(has('member-role')).toBe(false);
	expect(has('member-remove')).toBe(false);
	expect(document.body.textContent).toContain(en.host.orgManage);
	expect(has('recovery-request')).toBe(true);
	const buttons = [...document.body.querySelectorAll('button')].map((e) =>
		e.textContent?.trim()
	);
	expect(buttons).not.toContain(en.recovery.approve);
	expect(buttons).toContain(en.recovery.reject);
	expect(opens()).toContain(en.host.approve);
	await click(en.host.approve);
	expect(openWebApp).toHaveBeenLastCalledWith('/orgs/o1');

	await click(en.orgs.tabSettings);
	expect(has('policy-toggle')).toBe(false);
	expect(has('provisioner')).toBe(false);
	expect(has('org-leave')).toBe(false);
	expect(has('org-delete')).toBe(false);
	expect(document.body.textContent).toContain(en.host.orgSettings);
	expect(document.body.textContent).toContain(en.orgs.orgKeyFingerprint);
	expect(orgApi.getProvisioner).not.toHaveBeenCalled();
});

test('locked vaults: an old key is given up in the web app, restored here', async () => {
	useVaultStore().sealed = [
		{
			keyId: 1,
			publicKey: new Uint8Array(32),
			dataKeyWrap: null,
			createdAt: '2026-12-01T00:00:00Z',
			wraps: [],
		},
	];
	mount(LockedVaults, {
		attachTo: document.body,
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			provide: { [appHostKey as symbol]: host },
		},
	});
	expect(has('locked-give-up')).toBe(false);
	expect(has('locked-restore')).toBe(true);
	expect(opens()).toEqual([en.host.giveUp]);
	await click(en.host.giveUp);
	expect(openWebApp).toHaveBeenCalledWith('/');
});

// The desktop router has no `connect-extension` page: the welcome state of an
// empty vault must not link to it (a link to an unknown route throws).
test('vault: an empty vault renders on the desktop without the extension link', async () => {
	const names = [
		'unlock',
		'health',
		'duplicates',
		'transfer',
		'sends',
		'emergency',
		'orgs',
		'settings',
	];
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{ path: '/items/:id', name: 'item', component: VaultView },
			{
				path: '/emergency/:contactId',
				name: 'emergency-vault',
				component: page,
			},
			{ path: '/orgs/:orgId', name: 'org', component: page },
			...names.map((name) => ({
				path: `/${name}`,
				name,
				component: page,
			})),
		],
	});
	await router.push('/');
	mount(VaultView, {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			provide: { [appHostKey as symbol]: host },
		},
	});
	await flushPromises();
	expect(has('vault-welcome')).toBe(true);
	expect(has('welcome-import')).toBe(true);
	expect(has('welcome-extension')).toBe(false);
});

// The host decides, not the route table: a desktop router that has the page
// still shows no extension link.
test('vault: the extension link follows the host, not the route table', async () => {
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{
				path: '/connect-extension',
				name: 'connect-extension',
				component: page,
			},
			{ path: '/items/:id', name: 'item', component: VaultView },
			{
				path: '/emergency/:contactId',
				name: 'emergency-vault',
				component: page,
			},
			{ path: '/orgs/:orgId', name: 'org', component: page },
			...[
				'unlock',
				'health',
				'duplicates',
				'transfer',
				'sends',
				'emergency',
				'orgs',
				'settings',
			].map((name) => ({
				path: `/${name}`,
				name,
				component: page,
			})),
		],
	});
	await router.push('/');
	mount(VaultView, {
		attachTo: document.body,
		global: {
			plugins: [
				router,
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			provide: { [appHostKey as symbol]: host },
		},
	});
	await flushPromises();
	expect(has('vault-welcome')).toBe(true);
	expect(has('welcome-extension')).toBe(false);
});
