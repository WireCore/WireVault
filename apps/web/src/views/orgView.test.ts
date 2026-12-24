import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import { en } from '../locales';

const orgApi = vi.hoisted(() => ({
	listMembers: vi.fn(),
	getProvisioner: vi.fn(),
}));
vi.mock('@wirevault/client/lib/orgApi', () => orgApi);
const teamApi = vi.hoisted(() => ({
	listTeamMembers: vi.fn(),
	listTeams: vi.fn(),
}));
vi.mock('@wirevault/client/lib/teamApi', () => teamApi);
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
const recoveryApi = vi.hoisted(() => ({ listRequests: vi.fn() }));
vi.mock('@wirevault/client/lib/recoveryApi', () => recoveryApi);
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn(), fingerprint: vi.fn(async () => 'aa') },
}));

import OrgView from './OrgView.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useTeamsStore } from '@wirevault/client/stores/teams';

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

async function mountOrg(
	role: string,
	stale = false,
	extra: object = {},
	query = ''
) {
	useOrgsStore();
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [{ ...org(role, stale), ...extra }],
	});
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/orgs', name: 'orgs', component: OrgView },
			{ path: '/orgs/:orgId', name: 'org', component: OrgView },
			{ path: '/transfer', name: 'transfer', component: OrgView },
		],
	});
	await router.push(`/orgs/o1${query}`);
	const w = mount(OrgView, {
		attachTo: document.body,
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

async function openTab(label: string) {
	(
		[...document.body.querySelectorAll('[role=tab]')].find(
			(e) => e.textContent?.trim() === label
		) as HTMLElement
	).click();
	await flushPromises();
}
const has = (id: string) =>
	!!document.body.querySelector(`[data-testid="${id}"]`);

test('wirecloud mode: a managed org has no management buttons, points to WireCloud and keeps the provisioner', async () => {
	useSessionStore().instance = {
		authMode: 'wirecloud',
		wirecloudUrl: 'https://cloud.example.com',
		wirecloudAppUrl: 'https://app.cloud.example.com',
		registration: 'closed',
		mail: false,
		require2fa: false,
	};
	orgApi.listMembers.mockResolvedValue([
		{
			memberId: 'm2',
			userId: 'u2',
			name: 'Bob',
			email: 'bob@x.y',
			role: 'member',
			joinedAt: '',
			key: { keyId: 1, publicKey: 'AAAA', stale: false },
			orgKeyGranted: false,
			recovery: false,
			service: false,
		},
	]);
	orgApi.getProvisioner.mockResolvedValue(null);
	teamApi.listTeams.mockResolvedValue([{ id: 't1', keyHeldByActive: false }]);
	useTeamsStore().teams = vi.fn(() => [
		{
			id: 't1',
			name: 'Ops',
			kind: 'custom',
			isMember: true,
			managed: true,
			key: { keyId: 1, publicKey: 'AAAA', stale: false, grant: null },
			orgId: 'o1',
			status: 'waiting-team-key',
		},
	]) as never;
	const w = await mountOrg('owner', false, {
		wirecloud: { managed: true, suspended: false, limits: {} },
		keyHeldByActive: false,
	});
	const note = document.body.querySelector('[data-testid="org-managed"]')!;
	expect(note.textContent).toContain(en.wirecloud.managedNote);
	expect(note.querySelector('a')?.getAttribute('href')).toBe(
		'https://app.cloud.example.com'
	);
	expect(
		document.body.querySelector('[data-testid="org-key-unheld"]')
			?.textContent
	).toContain(en.wirecloud.orgKeyUnheld);
	expect(has('invite-open')).toBe(false);
	// Members: no role change, no removal.
	expect(document.body.textContent).toContain('bob@x.y');
	expect(has('member-role')).toBe(false);
	expect(has('member-remove')).toBe(false);
	// Teams: no creation; the team without an active key holder says so.
	await openTab(en.orgs.tabTeams);
	expect(has('team-create-form')).toBe(false);
	expect(
		document.body.querySelector('[data-testid="team-unheld"]')?.textContent
	).toContain(en.wirecloud.teamKeyUnheld);
	expect(teamApi.listTeams).toHaveBeenCalledWith('o1');
	// Settings: no leave, no delete, the provisioner stays.
	await openTab(en.orgs.tabSettings);
	expect(has('org-leave')).toBe(false);
	expect(has('org-delete')).toBe(false);
	expect(has('provisioner')).toBe(true);
	w.unmount();
});

test('wirecloud mode: a suspended org shows the same banner as the vault view, with its read-only end', async () => {
	orgApi.getProvisioner.mockResolvedValue(null);
	const until = '2027-01-11T12:00:00.000Z';
	const w = await mountOrg('member', false, {
		wirecloud: { managed: true, suspended: true, limits: {} },
		readOnlyUntil: until,
	});
	expect(
		document.body.querySelector('[data-testid="suspended-o1"]')?.textContent
	).toBe(
		en.wirecloud.suspendedOrg
			.replace('{name}', 'Acme')
			.replace('{date}', new Date(until).toLocaleDateString())
	);
	w.unmount();
	const active = await mountOrg('member', false, {
		wirecloud: { managed: true, suspended: false, limits: {} },
	});
	expect(has('suspended-o1')).toBe(false);
	active.unmount();
});

test('local mode: the owner keeps invitations, leave and delete, and sees no WireCloud note', async () => {
	orgApi.getProvisioner.mockResolvedValue(null);
	const w = await mountOrg('owner');
	expect(has('org-managed')).toBe(false);
	expect(has('org-key-unheld')).toBe(false);
	expect(has('invite-open')).toBe(true);
	await openTab(en.orgs.tabTeams);
	expect(has('team-create-form')).toBe(true);
	expect(teamApi.listTeams).not.toHaveBeenCalled();
	await openTab(en.orgs.tabSettings);
	expect(has('org-leave')).toBe(true);
	expect(has('org-delete')).toBe(true);
	w.unmount();
});

test('an unknown tab, and the audit tab for a plain member, fall back to the members', async () => {
	for (const [role, tab] of [
		['owner', 'nonsense'],
		['member', 'audit'],
	]) {
		const w = await mountOrg(role, false, {}, `?tab=${tab}`);
		expect(
			document.body
				.querySelector('[role=tab][aria-selected=true]')
				?.textContent?.trim()
		).toBe(en.orgs.tabMembers);
		w.unmount();
	}
});
