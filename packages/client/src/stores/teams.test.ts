import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { TeamKeyBody } from '../lib/teamApi';
import type { OrgDto, TeamDto } from '../lib/vaultApi';

const PUBLIC_KEY = new Uint8Array(32).fill(7);
const MEMBER_PK = new Uint8Array(32).fill(3);
const ORG_PK = new Uint8Array(32).fill(4);
const OTHER_PK = new Uint8Array(32).fill(5);
const TEAM_PK = new Uint8Array(32).fill(8);
const crypto = vi.hoisted(() => ({
	newKeyPair: vi.fn(),
	unwrapMembershipKey: vi.fn(),
	unwrapOrgKey: vi.fn(),
	wrapOrgKey: vi.fn(),
	wrapTeamKey: vi.fn(),
	unwrapTeamKey: vi.fn(),
	publicKeyOf: vi.fn(),
	wrapVaultKey: vi.fn(),
	releaseKey: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({
	listKeyRequests: vi.fn(),
	listMembers: vi.fn(),
	fulfilKeyRequest: vi.fn(),
}));
const teamApi = vi.hoisted(() => ({
	createTeam: vi.fn(),
	putTeamKeys: vi.fn(),
	addTeamMember: vi.fn(),
	removeTeamMember: vi.fn(),
}));
const api = vi.hoisted(() => ({ sync: vi.fn() }));
const items = vi.hoisted(() => ({
	vaultKey: vi.fn(),
	load: vi.fn(),
	vaults: [] as { id: string; orgId: string | null; role: string }[],
	dataVaults: [] as { id: string; orgId: string | null; role: string }[],
	staleItems: new Set<string>(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/teamApi', () => teamApi);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({ handle: 1, publicKey: PUBLIC_KEY }),
		sealed: [],
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));
vi.mock('./items', () => ({ useItemsStore: () => items }));

import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useTeamsStore } from './teams';

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status, body: null });
const team = (
	id: string,
	over: Partial<NonNullable<TeamDto['key']>> | null = {},
	kind: TeamDto['kind'] = 'custom'
): TeamDto => ({
	id,
	name: id,
	kind,
	isMember: true,
	key: over && {
		keyId: 1,
		publicKey: b64(TEAM_PK),
		stale: false,
		grant: { envelope: `tg-${id}` },
		orgGrant: null,
		...over,
	},
});
const orgDto = (over: Partial<OrgDto> = {}): OrgDto => ({
	id: 'o1',
	name: 'Acme',
	slug: 'acme-x',
	role: 'owner',
	policy: {
		adminsSeeAllVaults: true,
		recoveryEnabled: false,
		exportAllowed: true,
	},
	orgKey: {
		keyId: 1,
		publicKey: b64(ORG_PK),
		stale: false,
		grant: { envelope: 'wv1.org-grant' },
	},
	membership: {
		memberId: 'm1',
		key: {
			keyId: 1,
			publicKey: b64(MEMBER_PK),
			privateWrap: 'wv1.member-wrap',
			recovery: null,
			stale: false,
		},
	},
	teams: [],
	pendingKeyRequests: 0,
	...over,
});

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	let next = 40;
	crypto.newKeyPair.mockImplementation(async () => {
		next++;
		return { handle: next, publicKey: new Uint8Array(32).fill(next) };
	});
	crypto.unwrapMembershipKey.mockResolvedValue(20);
	crypto.unwrapOrgKey.mockResolvedValue(30);
	// Team key handles: 71 for t1, 72 for t2, …
	crypto.unwrapTeamKey.mockImplementation(
		async (_h: number, _e: string, teamId: string) =>
			70 + Number(teamId.slice(1))
	);
	crypto.publicKeyOf.mockImplementation(async (handle: number) =>
		handle === 20
			? MEMBER_PK
			: handle === 30
				? ORG_PK
				: handle === 73
					? OTHER_PK
					: handle > 70
						? TEAM_PK
						: PUBLIC_KEY
	);
	crypto.wrapTeamKey.mockImplementation(
		async (_h, to: Uint8Array, _t, _k, type: string) =>
			`wrap-${type}-${to[0]}`
	);
	crypto.releaseKey.mockResolvedValue(undefined);
	orgApi.listKeyRequests.mockResolvedValue([]);
	orgApi.listMembers.mockResolvedValue([
		{ memberId: 'm2', key: { keyId: 1, publicKey: b64(OTHER_PK) } },
	]);
	items.vaults = [];
	items.load.mockResolvedValue(undefined);
});

test('team key opened via own grant or via org grant; public key mismatch hides the team', async () => {
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	const sync = () => [
		orgDto({
			teams: [
				team('t1'),
				team('t2', { grant: null, orgGrant: { envelope: 'og-t2' } }),
				// The private key does not match the public key of the sync.
				team('t3'),
				team('t4', null, 'all'),
			],
		}),
	];
	await orgs.openChain(sync());
	expect(crypto.unwrapTeamKey).toHaveBeenCalledWith(
		20,
		'tg-t1',
		't1',
		1,
		'member',
		'm1'
	);
	expect(crypto.unwrapTeamKey).toHaveBeenCalledWith(
		30,
		'og-t2',
		't2',
		1,
		'org',
		'o1'
	);
	expect(teams.teamKeyHandle('t1')).toBe(71);
	expect(teams.teamKey('t1')).toMatchObject({ orgId: 'o1', via: 'member' });
	expect(teams.teamKeyHandle('t2')).toBe(72);
	expect(teams.teamKey('t2')).toMatchObject({ orgId: 'o1', via: 'org' });
	expect(teams.teamKeyHandle('t3')).toBeUndefined();
	expect(crypto.releaseKey).toHaveBeenCalledWith(73);
	expect(teams.teamKeyHandle('t4')).toBeUndefined();
	expect(teams.teams('o1').map((t) => [t.id, t.status])).toEqual([
		['t1', 'ready'],
		['t2', 'ready'],
		['t3', 'waiting-team-key'],
		['t4', 'needs-team-key'],
	]);

	// The same sync keeps the open keys; a plain member never needs to create
	// the all-members key.
	crypto.unwrapTeamKey.mockClear();
	await orgs.openChain(sync());
	expect(crypto.unwrapTeamKey).toHaveBeenCalledTimes(1);
	expect(crypto.unwrapTeamKey).toHaveBeenCalledWith(
		20,
		'tg-t3',
		't3',
		1,
		'member',
		'm1'
	);
	expect(teams.teamKeyHandle('t1')).toBe(71);
	await orgs.openChain([
		orgDto({ role: 'member', teams: [team('t4', null, 'all')] }),
	]);
	expect(teams.teams('o1')[0].status).toBe('waiting-team-key');
	// A key that left the sync is freed.
	expect(crypto.releaseKey).toHaveBeenCalledWith(71);
	expect(crypto.releaseKey).toHaveBeenCalledWith(72);
});

test('an owner or admin who is not in a keyless custom team does not create its key; a member of it does', async () => {
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	await orgs.openChain([
		orgDto({
			teams: [
				{ ...team('t1', null), isMember: false },
				team('t2', null),
				{ ...team('t3', null, 'all'), isMember: false },
			],
		}),
	]);
	expect(teams.teams('o1').map((t) => [t.id, t.status])).toEqual([
		['t1', 'waiting-team-key'],
		['t2', 'needs-team-key'],
		['t3', 'needs-team-key'],
	]);
});

test('createTeam wraps to the own verified membership key and, with D36 on, to the verified org key', async () => {
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	await orgs.openChain([orgDto()]);
	teamApi.createTeam.mockResolvedValue({});
	const id = await teams.createTeam('o1', 'Ops');
	expect(id).toMatch(/^[0-9a-f-]{36}$/);
	expect(crypto.publicKeyOf).toHaveBeenCalledWith(20);
	expect(crypto.wrapTeamKey).toHaveBeenCalledWith(
		41,
		MEMBER_PK,
		id,
		1,
		'member',
		'm1'
	);
	expect(crypto.wrapTeamKey).toHaveBeenCalledWith(
		41,
		ORG_PK,
		id,
		1,
		'org',
		'o1'
	);
	expect(teamApi.createTeam).toHaveBeenCalledWith('o1', {
		id,
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: b64(new Uint8Array(32).fill(41)),
			grants: [
				{
					granteeType: 'member',
					granteeId: 'm1',
					envelope: 'wrap-member-3',
				},
				{
					granteeType: 'org',
					granteeId: 'o1',
					envelope: 'wrap-org-4',
					orgKeyId: 1,
				},
			],
		},
	});
	expect(crypto.releaseKey).toHaveBeenCalledWith(41);
	expect(items.load).toHaveBeenCalledOnce();

	// D36 off: no org wrap.
	await orgs.openChain([
		orgDto({
			policy: {
				adminsSeeAllVaults: false,
				recoveryEnabled: false,
				exportAllowed: true,
			},
		}),
	]);
	await teams.createTeam('o1', 'Dev');
	const { key } = teamApi.createTeam.mock.lastCall?.[1] as {
		key: TeamKeyBody;
	};
	expect(key.grants).toEqual([
		{ granteeType: 'member', granteeId: 'm1', envelope: 'wrap-member-3' },
	]);

	// D36 on but the org key is not open here: nothing is sent.
	await orgs.openChain([
		orgDto({ orgKey: { ...orgDto().orgKey!, grant: null } }),
	]);
	await expect(teams.createTeam('o1', 'Sec')).rejects.toThrow(
		'ORG_NOT_READY'
	);
	expect(teamApi.createTeam).toHaveBeenCalledTimes(2);
});

test('afterSync creates the all-members team key once for a manager; 409 T-KE counts as done', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto({ teams: [team('t4', null, 'all')] })]);
	teamApi.putTeamKeys.mockRejectedValueOnce(apiError('T-KE', 409));
	api.sync.mockResolvedValue({ orgs: [orgDto({ teams: [team('t4')] })] });
	await orgs.afterSync();
	expect(teamApi.putTeamKeys).toHaveBeenCalledWith('t4', {
		keyId: 1,
		publicKey: b64(new Uint8Array(32).fill(41)),
		grants: [
			{
				granteeType: 'member',
				granteeId: 'm1',
				envelope: 'wrap-member-3',
			},
			{
				granteeType: 'org',
				granteeId: 'o1',
				envelope: 'wrap-org-4',
				orgKeyId: 1,
			},
		],
	});
	expect(crypto.releaseKey).toHaveBeenCalledWith(41);
	expect(api.sync).toHaveBeenCalledOnce();
	expect(orgs.lastError).toBeNull();
	expect(useTeamsStore().teamKeyHandle('t4')).toBe(74);
	await orgs.afterSync();
	expect(teamApi.putTeamKeys).toHaveBeenCalledOnce();
});

test('two syncs at once create a missing team key once: the second waits for the first', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([orgDto({ teams: [team('t4', null, 'all')] })]);
	let done!: () => void;
	teamApi.putTeamKeys.mockReturnValue(
		new Promise<void>((resolve) => (done = resolve))
	);
	const teams = useTeamsStore();
	const first = teams.createMissingKeys();
	const second = teams.createMissingKeys();
	await vi.waitFor(() => expect(teamApi.putTeamKeys).toHaveBeenCalled());
	done();
	expect(await Promise.all([first, second])).toEqual([
		{ changed: true, failure: null },
		{ changed: true, failure: null },
	]);
	expect(teamApi.putTeamKeys).toHaveBeenCalledOnce();
	expect(crypto.newKeyPair).toHaveBeenCalledOnce();
});

test('team_key is fulfilled only with a team key opened through this org and matching keyId/publicKey; a forged request for another org or a private vault is skipped without POST', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([
		orgDto({ teams: [team('t1')] }),
		orgDto({ id: 'o2', slug: 'b', teams: [] }),
	]);
	const member = {
		memberId: 'm2',
		userId: 'u2',
		name: 'Bo',
		key: { keyId: 1, publicKey: b64(OTHER_PK) },
	};
	const teamKey = (over: object = {}) => ({
		id: 'r',
		orgId: 'o1',
		kind: 'team_key' as const,
		keyId: 1,
		member,
		team: { id: 't1', keyId: 1, publicKey: b64(TEAM_PK) },
		org: { keyId: 1, publicKey: b64(ORG_PK) },
		...over,
	});
	const teamOrg = (over: object = {}) => ({
		...teamKey({ kind: 'team_org', member: undefined }),
		...over,
	});
	// Opened through the user key: a private vault, whatever the labels say.
	items.vaultKey.mockReturnValue({
		handle: 60,
		version: 1,
		orgId: null,
		teamId: null,
	});
	items.vaults = [{ id: 'private', orgId: 'o1', role: 'manage' }];
	orgApi.listKeyRequests.mockResolvedValue([
		// Another org claims the team that this client opened through o1.
		teamKey({ id: 'r1', orgId: 'o2' }),
		teamKey({ id: 'r2', keyId: 2 }),
		teamKey({
			id: 'r3',
			team: { id: 't1', keyId: 1, publicKey: b64(OTHER_PK) },
		}),
		teamKey({
			id: 'r4',
			team: { id: 't9', keyId: 1, publicKey: b64(TEAM_PK) },
		}),
		{
			id: 'r5',
			orgId: 'o1',
			kind: 'vault_org' as const,
			keyId: 1,
			vault: { id: 'private', keyVersion: 1 },
			org: { keyId: 1, publicKey: b64(ORG_PK) },
		},
		teamOrg({ id: 'r6', org: { keyId: 2, publicKey: b64(ORG_PK) } }),
		teamOrg({ id: 'r7', orgId: 'o2' }),
		teamKey({ id: 'r8' }),
		teamOrg({ id: 'r9' }),
	]);
	await orgs.processKeyRequests();
	expect(crypto.wrapTeamKey.mock.calls).toEqual([
		[71, OTHER_PK, 't1', 1, 'member', 'm2'],
		[71, ORG_PK, 't1', 1, 'org', 'o1'],
	]);
	expect(crypto.wrapVaultKey).not.toHaveBeenCalled();
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r8', { envelope: 'wrap-member-5' }],
		['r9', { envelope: 'wrap-org-4', orgKeyId: 1 }],
	]);
	expect(orgs.lastError).toBeNull();
});

test('addMember, removeMember and leave call the team routes and reload', async () => {
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	await orgs.openChain([orgDto({ teams: [team('t1')] })]);
	await teams.addMember('t1', 'm2');
	expect(teamApi.addTeamMember).toHaveBeenCalledWith('t1', 'm2');
	await teams.removeMember('t1', 'm2');
	expect(teamApi.removeTeamMember).toHaveBeenCalledWith('t1', 'm2');
	await teams.leave('t1');
	expect(teamApi.removeTeamMember).toHaveBeenLastCalledWith('t1', 'm1');
	expect(items.load).toHaveBeenCalledTimes(3);
	await expect(teams.leave('t9')).rejects.toThrow('TEAM_NOT_FOUND');
});

test('lock releases team key handles', async () => {
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	await orgs.openChain([orgDto({ teams: [team('t1')] })]);
	expect(teams.teamKeyHandle('t1')).toBe(71);
	orgs.clear();
	expect(crypto.releaseKey).toHaveBeenCalledWith(71);
	expect(teams.teamKeyHandle('t1')).toBeUndefined();
	expect(teams.teams('o1')).toEqual([]);

	// A chain still opening when the vault locks keeps nothing.
	let open!: (handle: number) => void;
	crypto.unwrapTeamKey.mockImplementationOnce(
		() => new Promise<number>((resolve) => (open = resolve))
	);
	const running = orgs.openChain([orgDto({ teams: [team('t2')] })]);
	await vi.waitFor(() => expect(open).toBeDefined());
	orgs.clear();
	open(72);
	await running;
	expect(crypto.releaseKey).toHaveBeenCalledWith(72);
	expect(teams.teamKeyHandle('t2')).toBeUndefined();
});

test('team_key wraps only to the members list key; a team key opened via the org wrap fulfils too; a team id named under two orgs counts only for the org that opened it', async () => {
	const orgs = useOrgsStore();
	await orgs.openChain([
		orgDto({
			teams: [
				team('t1', { grant: null, orgGrant: { envelope: 'og-t1' } }),
			],
		}),
		// The same team id under another org of the user.
		orgDto({ id: 'o2', slug: 'b', teams: [team('t1')] }),
	]);
	expect(useTeamsStore().teamKey('t1')).toMatchObject({
		orgId: 'o1',
		via: 'org',
	});
	const request = (
		id: string,
		orgId: string,
		memberId: string,
		key: Uint8Array
	) => ({
		id,
		orgId,
		kind: 'team_key' as const,
		keyId: 1,
		member: {
			memberId,
			userId: 'u',
			name: 'X',
			key: { keyId: 1, publicKey: b64(key) },
		},
		team: { id: 't1', keyId: 1, publicKey: b64(TEAM_PK) },
		org: { keyId: 1, publicKey: b64(ORG_PK) },
	});
	orgApi.listKeyRequests.mockResolvedValue([
		request('r1', 'o2', 'm2', OTHER_PK),
		// The server's own key for a real member, not the one in the list.
		request('r2', 'o1', 'm2', PUBLIC_KEY),
		request('r3', 'o1', 'm4', OTHER_PK),
		request('r4', 'o1', 'm2', OTHER_PK),
	]);
	await orgs.processKeyRequests();
	// Loaded once, and only for the org whose request got that far.
	expect(orgApi.listMembers.mock.calls).toEqual([['o1']]);
	expect(crypto.wrapTeamKey.mock.calls).toEqual([
		[71, OTHER_PK, 't1', 1, 'member', 'm2'],
	]);
	expect(orgApi.fulfilKeyRequest.mock.calls).toEqual([
		['r4', { envelope: 'wrap-member-5' }],
	]);
	expect(orgs.lastError).toBeNull();

	// Without the members list nothing member-targeted is wrapped.
	orgApi.fulfilKeyRequest.mockClear();
	orgApi.listMembers.mockRejectedValue(apiError('INTERNAL', 500));
	await orgs.processKeyRequests();
	expect(orgApi.fulfilKeyRequest).not.toHaveBeenCalled();
	expect(orgs.lastError).toBeNull();
});

test('nothing is wrapped to a stale org key: no team_org or vault_org fulfilment, no team with an org wrap (RO-ORD), a missing team key waits; a manager sets the key of a team that lost it', async () => {
	const orgs = useOrgsStore();
	const teams = useTeamsStore();
	const stale = orgDto({
		orgKey: { ...orgDto().orgKey!, stale: true },
		teams: [team('t1'), team('t5', null)],
	});
	await orgs.openChain([stale]);
	// A custom team without a key (its last holder left) needs one too.
	expect(teams.teams('o1').map((t) => [t.id, t.status])).toEqual([
		['t1', 'ready'],
		['t5', 'needs-team-key'],
	]);
	items.vaultKey.mockReturnValue({
		handle: 60,
		version: 1,
		orgId: 'o1',
		teamId: null,
		writable: true,
	});
	items.vaults = [{ id: 'v1', orgId: 'o1', role: 'manage' }];
	const org = { keyId: 1, publicKey: b64(ORG_PK) };
	orgApi.listKeyRequests.mockResolvedValue([
		{
			id: 'r1',
			orgId: 'o1',
			kind: 'team_org' as const,
			keyId: 1,
			team: { id: 't1', keyId: 1, publicKey: b64(TEAM_PK) },
			org,
		},
		{
			id: 'r2',
			orgId: 'o1',
			kind: 'vault_org' as const,
			keyId: 1,
			vault: { id: 'v1', keyVersion: 1 },
			org,
		},
	]);
	await orgs.processKeyRequests();
	expect(orgApi.fulfilKeyRequest).not.toHaveBeenCalled();
	expect(crypto.wrapTeamKey).not.toHaveBeenCalled();
	expect(crypto.wrapVaultKey).not.toHaveBeenCalled();
	expect(orgs.lastError).toBeNull();

	await expect(teams.createTeam('o1', 'Sec')).rejects.toThrow('RO-ORD');
	expect(teamApi.createTeam).not.toHaveBeenCalled();
	expect(await teams.createMissingKeys()).toEqual({
		changed: false,
		failure: null,
	});
	expect(teamApi.putTeamKeys).not.toHaveBeenCalled();

	// Rotated: the key of t5 is set, and the requests are answered.
	await orgs.openChain([{ ...stale, orgKey: orgDto().orgKey }]);
	expect(await teams.createMissingKeys()).toEqual({
		changed: true,
		failure: null,
	});
	expect(teamApi.putTeamKeys).toHaveBeenCalledWith(
		't5',
		expect.objectContaining({ keyId: 1 })
	);
	await orgs.processKeyRequests();
	expect(
		orgApi.fulfilKeyRequest.mock.calls.map((c: unknown[]) => c[0])
	).toEqual(['r1', 'r2']);
});
