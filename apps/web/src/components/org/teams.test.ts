import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import type { OrgRole } from '@wirevault/client/lib/vaultApi';
import { de, en } from '../../locales';

const teamApi = vi.hoisted(() => ({
	listTeamMembers: vi.fn(),
	listTeams: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/lib/teamApi', () => teamApi);
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		lockAll: vi.fn(),
		fingerprint: vi.fn(
			async () => 'aaaa bbbb cccc dddd eeee ffff 0000 1111'
		),
	},
}));

import TeamList from './TeamList.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useTeamsStore } from '@wirevault/client/stores/teams';

const team = (over: object) => ({
	id: 't1',
	name: 'Ops',
	kind: 'custom',
	isMember: true,
	key: null,
	orgId: 'o1',
	status: 'ready',
	...over,
});
const orgMember = (id: string, over: object = {}) => ({
	memberId: `m-${id}`,
	userId: id,
	name: `Name ${id}`,
	email: `${id}@x.y`,
	role: 'member' as const,
	joinedAt: '',
	key: { keyId: 1, publicKey: 'AAAA', stale: false },
	orgKeyGranted: false,
	recovery: false,
	service: false,
	serviceKind: null,
	...over,
});
const teamMember = (id: string, over: object = {}) => ({
	memberId: `m-${id}`,
	userId: id,
	name: `Name ${id}`,
	email: `${id}@x.y`,
	key: { keyId: 1, publicKey: 'AAAA' },
	teamKeyGranted: true,
	...over,
});
const apiError = (code: string, body: object = {}) =>
	Object.assign(new Error(code), { code, status: 409, body });

let store: ReturnType<typeof useTeamsStore>;
async function mountList(
	role: OrgRole = 'admin',
	teams: object[] = [team({})],
	extra: object = {}
) {
	store.teams = vi.fn(() => teams) as never;
	const wrapper = mount(TeamList, {
		props: {
			orgId: 'o1',
			role,
			members: [
				orgMember('me'),
				orgMember('bob'),
				orgMember('eve'),
				orgMember('svc', { service: true }),
			],
			userId: 'me',
			...extra,
		},
		global: {
			// The team opens in a dialog: render it in place.
			stubs: { teleport: true },
			plugins: [
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return wrapper;
}
const open = async (w: Awaited<ReturnType<typeof mountList>>, id = 't1') => {
	await w.get(`[data-testid="team-open-${id}"]`).trigger('click');
	await flushPromises();
};

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useItemsStore().load = vi.fn().mockResolvedValue(undefined);
	store = useTeamsStore();
	Object.defineProperty(useOrgsStore(), 'orgs', { value: [{ id: 'o1' }] });
	store.createTeam = vi.fn().mockResolvedValue('t9');
	store.addMember = vi.fn().mockResolvedValue(undefined);
	store.removeMember = vi.fn().mockResolvedValue(undefined);
	store.leave = vi.fn().mockResolvedValue(undefined);
	store.renameTeam = vi.fn().mockResolvedValue(undefined);
	store.deleteTeam = vi.fn().mockResolvedValue(undefined);
	teamApi.listTeamMembers.mockResolvedValue([
		teamMember('me'),
		teamMember('bob', { teamKeyGranted: false }),
	]);
	ui.confirm.mockResolvedValue(true);
});

test('every role sees the teams with their status; only managers get the create form', async () => {
	const teams = [
		team({}),
		team({ id: 't2', name: 'Wait', status: 'waiting-team-key' }),
		team({ id: 't3', name: 'Other', isMember: false }),
		team({ id: 'a', name: 'Everyone', kind: 'all' }),
	];
	for (const role of ['owner', 'admin', 'member'] as const) {
		const w = await mountList(role, teams);
		expect(w.get('[data-testid="team-t1"]').text()).toContain('Ops');
		expect(w.get('[data-testid="team-t1"]').text()).toContain(
			en.teams.status.ready
		);
		expect(w.get('[data-testid="team-t2"]').text()).toContain(
			en.teams.status['waiting-team-key']
		);
		expect(w.get('[data-testid="team-t3"]').text()).toContain(
			en.teams.notMember
		);
		expect(w.get('[data-testid="team-a"]').text()).toContain(
			en.teams.allMembers
		);
		expect(w.find('[data-testid="team-create"]').exists()).toBe(
			role !== 'member'
		);
	}
});

test('a manager creates a team by name', async () => {
	const w = await mountList('admin');
	await w.get('[data-testid="team-create-name"]').setValue(' Support ');
	await w.get('[data-testid="team-create-form"]').trigger('submit');
	await flushPromises();
	expect(store.createTeam).toHaveBeenCalledWith('o1', 'Support');
});

test('a refused creation shows T-EX', async () => {
	(store.createTeam as ReturnType<typeof vi.fn>).mockRejectedValue(
		apiError('T-EX')
	);
	const w = await mountList('admin');
	await w.get('[data-testid="team-create-name"]').setValue('Ops');
	await w.get('[data-testid="team-create-form"]').trigger('submit');
	await flushPromises();
	expect(w.get('[data-testid="team-error"]').text()).toBe(en.errors['T-EX']);
});

test('team members show fingerprint and status; a manager adds and removes', async () => {
	const w = await mountList('admin');
	await open(w);
	expect(teamApi.listTeamMembers).toHaveBeenCalledWith('t1');
	const bob = w.get('[data-testid="tm-m-bob"]');
	expect(bob.text()).toContain(en.teams.member.waiting);
	expect(w.get('[data-testid="tm-m-me"]').text()).toContain(
		en.teams.member.ready
	);
	expect(bob.get('[data-testid="fingerprint"]').text()).toContain(
		'aaaa bbbb'
	);
	// Only org members who are not in the team are offered.
	expect(w.find('[data-testid="tm-add-m-bob"]').exists()).toBe(false);
	await w.get('[data-testid="tm-add-m-eve"]').trigger('click');
	await flushPromises();
	expect(store.addMember).toHaveBeenCalledWith('t1', 'm-eve');
	await bob.get('[data-testid="tm-remove"]').trigger('click');
	await flushPromises();
	expect(store.removeMember).toHaveBeenCalledWith('t1', 'm-bob');
});

test('a plain member can leave a custom team but not add or remove', async () => {
	const w = await mountList('member');
	await open(w);
	expect(w.find('[data-testid="tm-remove"]').exists()).toBe(false);
	expect(w.find('[data-testid="tm-add-m-eve"]').exists()).toBe(false);
	expect(w.find('[data-testid="team-rename"]').exists()).toBe(false);
	expect(w.find('[data-testid="team-delete"]').exists()).toBe(false);
	await w.get('[data-testid="team-leave"]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalled();
	expect(store.leave).toHaveBeenCalledWith('t1');
});

test('"all members" is visible but locked for every role', async () => {
	for (const role of ['owner', 'member'] as const) {
		const w = await mountList(role, [
			team({ id: 'a', name: 'Everyone', kind: 'all' }),
		]);
		await open(w, 'a');
		expect(w.find('[data-testid="team-all-note"]').exists()).toBe(true);
		for (const id of [
			'team-rename',
			'team-delete',
			'team-leave',
			'tm-remove',
			'tm-add-m-eve',
		])
			expect(w.find(`[data-testid="${id}"]`).exists()).toBe(false);
		expect(w.find('[data-testid="tm-m-bob"]').exists()).toBe(true);
	}
});

test('a manager renames and deletes a custom team', async () => {
	const w = await mountList('owner');
	await open(w);
	await w.get('[data-testid="team-rename-name"]').setValue('Ops 2');
	await w.get('[data-testid="team-rename-form"]').trigger('submit');
	await flushPromises();
	expect(store.renameTeam).toHaveBeenCalledWith('t1', 'Ops 2');
	await w.get('[data-testid="team-delete"]').trigger('click');
	await flushPromises();
	expect(store.deleteTeam).toHaveBeenCalledWith('t1');
});

test.each([
	['T-VG', 'team-delete'],
	['T-MEM', 'tm-add-m-eve'],
	['T-ALL', 'tm-add-m-eve'],
])('%s is shown in words', async (code, button) => {
	const failing = apiError(code);
	for (const fn of [store.deleteTeam, store.addMember])
		(fn as ReturnType<typeof vi.fn>).mockRejectedValue(failing);
	const w = await mountList('admin');
	await open(w);
	await w.get(`[data-testid="${button}"]`).trigger('click');
	await flushPromises();
	expect(w.get('[data-testid="team-error"]').text()).toBe(
		new Map(Object.entries(en.errors)).get(code)
	);
});

test('T-LK names the teams that would be left without a key holder', async () => {
	(store.leave as ReturnType<typeof vi.fn>).mockRejectedValue(
		apiError('T-LK', { teamIds: ['t1'] })
	);
	const w = await mountList('member');
	await open(w);
	await w.get('[data-testid="team-leave"]').trigger('click');
	await flushPromises();
	const text = w.get('[data-testid="team-error"]').text();
	expect(text).toContain('Ops');
	expect(text).not.toBe(en.errors.generic);
});

test('a managed team: no create, rename, delete or leave; only the provisioner is added or removed', async () => {
	teamApi.listTeams.mockResolvedValue([
		{ id: 't1', keyHeldByActive: true },
		{ id: 't2', keyHeldByActive: false },
	]);
	teamApi.listTeamMembers.mockResolvedValue([
		teamMember('me'),
		teamMember('bob'),
		teamMember('svc'),
	]);
	const w = await mountList(
		'owner',
		[
			team({ managed: true }),
			team({ id: 't2', name: 'Dev', managed: true }),
		],
		{ managed: true }
	);
	expect(w.find('[data-testid="team-create-form"]').exists()).toBe(false);
	// Only the team whose key no active member holds gets the hint.
	expect(
		w
			.get('[data-testid="team-t2"]')
			.get('[data-testid="team-unheld"]')
			.text()
	).toBe(en.wirecloud.teamKeyUnheld);
	expect(
		w
			.get('[data-testid="team-t1"]')
			.find('[data-testid="team-unheld"]')
			.exists()
	).toBe(false);
	await open(w);
	for (const id of ['team-rename', 'team-delete', 'team-leave'])
		expect(w.find(`[data-testid="${id}"]`).exists()).toBe(false);
	expect(
		w
			.get('[data-testid="tm-m-bob"]')
			.find('[data-testid="tm-remove"]')
			.exists()
	).toBe(false);
	expect(w.find('[data-testid="tm-add-m-eve"]').exists()).toBe(false);
	await w
		.get('[data-testid="tm-m-svc"]')
		.get('[data-testid="tm-remove"]')
		.trigger('click');
	await flushPromises();
	expect(store.removeMember).toHaveBeenCalledWith('t1', 'm-svc');
});

test('automation service accounts are never offered for a team (SA-RO)', async () => {
	teamApi.listTeams.mockResolvedValue([]);
	const members = [
		orgMember('me'),
		orgMember('eve'),
		orgMember('ci', { service: true, serviceKind: 'automation' }),
	];
	const w = await mountList('admin', [team({})], { members });
	await open(w);
	expect(w.find('[data-testid="tm-add-m-eve"]').exists()).toBe(true);
	expect(w.find('[data-testid="tm-add-m-ci"]').exists()).toBe(false);
	const managed = await mountList('admin', [team({ managed: true })], {
		managed: true,
		members,
	});
	await open(managed);
	expect(managed.find('[data-testid="tm-add-m-ci"]').exists()).toBe(false);
});

test('a managed team offers the provisioner to add', async () => {
	teamApi.listTeams.mockResolvedValue([]);
	const w = await mountList('admin', [team({ managed: true })], {
		managed: true,
	});
	await open(w);
	expect(w.find('[data-testid="tm-add-m-eve"]').exists()).toBe(false);
	await w.get('[data-testid="tm-add-m-svc"]').trigger('click');
	await flushPromises();
	expect(store.addMember).toHaveBeenCalledWith('t1', 'm-svc');
});

test('a plain member of a managed org gets no key-holder hint and no team list call', async () => {
	const w = await mountList('member', [team({ managed: true })], {
		managed: true,
	});
	expect(teamApi.listTeams).not.toHaveBeenCalled();
	expect(w.find('[data-testid="team-unheld"]').exists()).toBe(false);
	await open(w);
	expect(w.find('[data-testid="team-leave"]').exists()).toBe(false);
});

test('the key-holder hint is asked for again after each sync', async () => {
	teamApi.listTeams
		.mockResolvedValueOnce([{ id: 't1', keyHeldByActive: false }])
		.mockResolvedValueOnce([{ id: 't1', keyHeldByActive: true }]);
	const w = await mountList('admin', [team({})], { managed: true });
	expect(w.find('[data-testid=team-unheld]').exists()).toBe(true);
	// A sync gives the store a new team list.
	store.teams = vi.fn(() => [team({})]) as never;
	await flushPromises();
	expect(teamApi.listTeams).toHaveBeenCalledTimes(2);
	expect(w.find('[data-testid=team-unheld]').exists()).toBe(false);
});

test('an older answer of the key-holder hint never overwrites a newer one', async () => {
	let first: (rows: unknown[]) => void = () => {};
	teamApi.listTeams
		.mockReturnValueOnce(new Promise((done) => (first = done)))
		.mockResolvedValueOnce([{ id: 't1', keyHeldByActive: true }]);
	const w = await mountList('admin', [team({})], { managed: true });
	store.teams = vi.fn(() => [team({})]) as never;
	await flushPromises();
	expect(teamApi.listTeams).toHaveBeenCalledTimes(2);
	// The first request answers last, with the old state.
	first([{ id: 't1', keyHeldByActive: false }]);
	await flushPromises();
	expect(w.find('[data-testid=team-unheld]').exists()).toBe(false);
});

test('the new texts exist in en and de', () => {
	const codes = [
		'T-LK',
		'T-ALL',
		'T-VG',
		'T-MEM',
		'T-EX',
		'T-NK',
		'RO-VER',
		'ROTATION_KEY_MISSING',
		'ROTATION_KEY_MISMATCH',
		'ROTATION_NAME',
		'ROTATION_ITEM',
		'ROTATION_CONFLICT',
		'ROTATION_RECIPIENTS',
	];
	for (const messages of [en, de])
		for (const code of codes)
			expect(
				new Map(Object.entries(messages.errors)).get(code)
			).toBeTruthy();
	const keys = (o: object): string[] =>
		Object.entries(o).flatMap(([k, v]: [string, unknown]) =>
			typeof v === 'object' && v ? keys(v).map((s) => `${k}.${s}`) : [k]
		);
	expect(keys(de.teams).sort()).toEqual(keys(en.teams).sort());
	expect(keys(de.rotation).sort()).toEqual(keys(en.rotation).sort());
});
