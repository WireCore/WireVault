import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { RotationInfo, RotationItem } from '../lib/rotationApi';
import type { HistoryDto, ItemDto, VaultDto } from '../lib/vaultApi';

const MEMBER_PK = new Uint8Array(32).fill(3);
const ORG_PK = new Uint8Array(32).fill(4);
const OTHER_PK = new Uint8Array(32).fill(5);
const TEAM_PK = new Uint8Array(32).fill(8);
const EVIL_PK = new Uint8Array(32).fill(9);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const crypto = vi.hoisted(() => ({
	newKeyPair: vi.fn(),
	newSymmetricKey: vi.fn(),
	publicKeyOf: vi.fn(),
	wrapOrgKey: vi.fn(),
	wrapTeamKey: vi.fn(),
	wrapVaultKey: vi.fn(),
	sealVaultName: vi.fn(),
	openItemKey: vi.fn(),
	sealItemKey: vi.fn(),
	resealItemBlob: vi.fn(),
	openItem: vi.fn(),
	releaseKey: vi.fn(),
}));
const rotationApi = vi.hoisted(() => ({
	getRotation: vi.fn(),
	startRotation: vi.fn(),
	rotateItems: vi.fn(),
	putRotationGrants: vi.fn(),
	completeRotation: vi.fn(),
	getTeamRotation: vi.fn(),
	rotateTeam: vi.fn(),
	getRekey: vi.fn(),
	rekey: vi.fn(),
}));
const api = vi.hoisted(() => ({ sync: vi.fn(), itemHistory: vi.fn() }));
const orgApi = vi.hoisted(() => ({ listMembers: vi.fn() }));
// The stores the engine reads, as plain fakes.
const items = vi.hoisted(() => ({
	vaults: [] as object[],
	openVaultKeys: vi.fn(),
	load: vi.fn(),
}));
const orgs = vi.hoisted(() => ({
	orgs: [] as object[],
	openedOrgKey: vi.fn(),
	membershipHandle: vi.fn(),
}));
const teams = vi.hoisted(() => ({
	list: [] as { id: string; orgId: string; key: object | null }[],
	teams: vi.fn(),
	teamKey: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/rotationApi', () => rotationApi);
vi.mock('../lib/orgApi', () => orgApi);
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
vi.mock('./items', () => ({ useItemsStore: () => items }));
vi.mock('./orgs', () => ({ useOrgsStore: () => orgs }));
vi.mock('./teams', () => ({ useTeamsStore: () => teams }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		withProof: <T>(action: () => Promise<T>) => action(),
	}),
}));

import { useRotationStore } from './rotation';
import { useSessionStore } from './session';

const apiError = (code: string, status = 409, body: object = {}) =>
	Object.assign(new Error(code), { code, status, body: { code, ...body } });
// The item batches the engine sent.
const batches = () =>
	rotationApi.rotateItems.mock.calls.map(
		(c) => (c as [string, RotationItem[]])[1]
	);
// Settles every promise chain that does not wait on a (fake) timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));

const teamKey = (over: object = {}) => ({
	keyId: 1,
	publicKey: b64(TEAM_PK),
	stale: false,
	grant: { envelope: 'tg' },
	orgGrant: null,
	...over,
});
const org = (over: object = {}) => ({
	id: 'o1',
	role: 'owner',
	policy: { adminsSeeAllVaults: true },
	orgKey: {
		keyId: 1,
		publicKey: b64(ORG_PK),
		stale: false,
		grant: { envelope: 'og' },
	},
	membership: {
		memberId: 'm1',
		key: { keyId: 1, publicKey: b64(MEMBER_PK), privateWrap: 'mw' },
	},
	teams: [{ id: 't1', kind: 'custom', isMember: true, key: teamKey() }],
	status: 'ready',
	...over,
});
const vaultInfo = (over: object = {}) => ({
	id: 'v1',
	name: 'Shared',
	role: 'manage',
	revision: 1,
	keyVersion: 1,
	orgId: 'o1',
	keyStale: true,
	rotating: null,
	...over,
});
const recipients = (): RotationInfo['recipients'] => [
	{
		granteeType: 'member',
		granteeId: 'm1',
		role: 'manage',
		keyId: 1,
		publicKey: b64(MEMBER_PK),
	},
	{
		granteeType: 'member',
		granteeId: 'm2',
		role: 'write',
		keyId: 1,
		publicKey: b64(OTHER_PK),
	},
	{
		granteeType: 'team',
		granteeId: 't1',
		role: 'read',
		keyId: 1,
		publicKey: b64(TEAM_PK),
	},
	{
		granteeType: 'org',
		granteeId: 'o1',
		role: 'manage',
		keyId: 1,
		publicKey: b64(ORG_PK),
	},
];

/// A fake server for one vault v1 of org o1 with `count` items, each with
/// `history` versions. Items are made on the fly from a small state per id,
/// so that a large vault stays light.
function fakeVault(
	count: number,
	{ history = 1, data = (id: string) => `data-${id}` } = {}
) {
	const state = new Map(
		Array.from({ length: count }, (_, n) => [
			`i${String(n).padStart(4, '0')}`,
			{ revision: 1, vaultKeyVersion: 1, itemKeyVersion: 1 },
		])
	);
	const server = {
		state,
		keyVersion: 1,
		rotating: null as null | { by: string; heartbeatAt: string },
		recipients: recipients(),
		// Item ids the next batch reports as conflicts (edited meanwhile).
		conflicts: [] as string[],
		remaining: () =>
			[...state.values()].filter(
				(i) => i.vaultKeyVersion < server.keyVersion
			).length + (server.rotating ? 0 : state.size),
	};
	const versions = () =>
		server.rotating
			? {
					fromVersion: server.keyVersion - 1,
					toVersion: server.keyVersion,
				}
			: {
					fromVersion: server.keyVersion,
					toVersion: server.keyVersion + 1,
				};
	rotationApi.getRotation.mockImplementation(async () => ({
		...versions(),
		rotating: server.rotating,
		recipients: server.recipients,
		remaining: server.remaining(),
	}));
	rotationApi.startRotation.mockImplementation(
		async (_id: string, body: { name?: string }) => {
			if (!server.rotating) {
				if (!body.name) throw apiError('V-IP', 400);
				server.keyVersion++;
			}
			server.rotating = {
				by: 'u1',
				heartbeatAt: new Date().toISOString(),
			};
		}
	);
	rotationApi.rotateItems.mockImplementation(
		async (_id: string, batch: RotationItem[]) => {
			const conflicts: string[] = [];
			for (const entry of batch) {
				const item = state.get(entry.id)!;
				if (
					server.conflicts.includes(entry.id) ||
					item.revision !== entry.revision
				) {
					// Someone saved it meanwhile: a new revision, still old.
					item.revision++;
					conflicts.push(entry.id);
					continue;
				}
				Object.assign(item, {
					revision: item.revision + 1,
					vaultKeyVersion: entry.vaultKeyVersion,
					itemKeyVersion: entry.itemKeyVersion,
				});
			}
			return { conflicts, remaining: server.remaining() };
		}
	);
	rotationApi.putRotationGrants.mockResolvedValue(undefined);
	rotationApi.completeRotation.mockImplementation(async () => {
		const left = server.remaining();
		if (left) throw apiError('RO-INC', 409, { remaining: left });
		server.rotating = null;
	});
	const vaultDto = (): VaultDto => ({
		id: 'v1',
		name: 'sealed',
		keyVersion: server.keyVersion,
		revision: 1,
		role: 'manage',
		grant: {
			envelope: `g${server.keyVersion}`,
			keyVersion: server.keyVersion,
		},
		travelSafe: false,
		approvalRequired: false,
		orgId: 'o1',
		via: 'member',
		teamId: null,
		keyStale: false,
		rotating: server.rotating && {
			...server.rotating,
			fromGrant: {
				envelope: `g${server.keyVersion - 1}`,
				keyVersion: server.keyVersion - 1,
			},
		},
	});
	api.sync.mockImplementation(async () => ({
		vaults: [vaultDto()],
		items: [...state].map(([id, i]): ItemDto => ({
			id,
			vaultId: 'v1',
			itemKey: `ik-${id}`,
			itemKeyVersion: i.itemKeyVersion,
			vaultKeyVersion: i.vaultKeyVersion,
			schemaVersion: 1,
			data: data(id),
			revision: i.revision,
			deletedAt: null,
			purgedAt: null,
			updatedAt: '2026-12-10T00:00:00Z',
		})),
		folders: [],
		metas: [],
		orgs: [],
	}));
	api.itemHistory.mockImplementation(async (id: string) =>
		Array.from({ length: history }, (_, n): HistoryDto => ({
			revision: n + 1,
			itemKeyVersion: state.get(id)!.itemKeyVersion,
			schemaVersion: 1,
			data: `h${n}-${data(id)}`,
			createdAt: '2026-12-01T00:00:00Z',
		}))
	);
	return server;
}

// Every handle the engine got, to check it gives each one back.
let handles: Set<number>;

// A new pinia (a fresh rotation store) with the signed-in user u1.
const freshPinia = () => {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
};

beforeEach(() => {
	vi.resetAllMocks();
	freshPinia();
	handles = new Set();
	let next = 100;
	const fresh = () => {
		handles.add(++next);
		return next;
	};
	crypto.newSymmetricKey.mockImplementation(async () => fresh());
	crypto.newKeyPair.mockImplementation(async () => {
		const handle = fresh();
		return { handle, publicKey: new Uint8Array(32).fill(handle % 256) };
	});
	crypto.openItemKey.mockImplementation(async () => fresh());
	crypto.publicKeyOf.mockImplementation(async (h: number) =>
		h === 20 ? MEMBER_PK : EVIL_PK
	);
	crypto.wrapVaultKey.mockImplementation(
		async (_k, to: Uint8Array) => `vw-${to[0]}`
	);
	crypto.wrapTeamKey.mockImplementation(
		async (_k, to: Uint8Array) => `tw-${to[0]}`
	);
	crypto.wrapOrgKey.mockImplementation(
		async (_k, to: Uint8Array) => `ow-${to[0]}`
	);
	crypto.sealVaultName.mockResolvedValue('sealed-name');
	crypto.sealItemKey.mockResolvedValue('sealed-ik');
	crypto.resealItemBlob.mockImplementation(
		async (_a, _b, data: string) => `re-${data}`
	);
	crypto.releaseKey.mockImplementation(async (h: number) => {
		handles.delete(h);
	});
	items.vaults = [];
	items.load.mockResolvedValue(undefined);
	// The fake chain: the sync's grant opens the key of its version, the
	// old one comes from `fromGrant`; both through o1's membership key.
	items.openVaultKeys.mockImplementation(async (v: VaultDto) => ({
		key: {
			handle: fresh(),
			version: v.grant.keyVersion,
			orgId: v.via === 'user' ? null : v.orgId,
			teamId: null,
		},
		...(v.rotating?.fromGrant && {
			old: { handle: fresh(), version: v.rotating.fromGrant.keyVersion },
		}),
	}));
	orgs.orgs = [org()];
	orgs.membershipHandle.mockReturnValue(20);
	orgs.openedOrgKey.mockReturnValue({
		handle: 30,
		keyId: 1,
		publicKey: b64(ORG_PK),
		envelope: 'og',
	});
	teams.list = [];
	teams.teams.mockImplementation(() => teams.list);
	teams.teamKey.mockReturnValue(undefined);
	orgApi.listMembers.mockResolvedValue([
		{
			memberId: 'm1',
			role: 'owner',
			key: { keyId: 1, publicKey: b64(MEMBER_PK) },
		},
		{
			memberId: 'm2',
			role: 'member',
			key: { keyId: 1, publicKey: b64(OTHER_PK) },
		},
	]);
});

afterEach(() => {
	vi.useRealTimers();
});

test('order: stale org key before stale team keys before keyStale vaults; vaults needing them wait (RO-ORD) instead of failing', async () => {
	const rotation = useRotationStore();
	const staleOrg = org({
		orgKey: { ...org().orgKey, stale: true },
		teams: [
			{
				id: 't1',
				kind: 'custom',
				isMember: true,
				key: teamKey({ stale: true }),
			},
		],
	});
	orgs.orgs = [staleOrg];
	teams.list = [{ id: 't1', orgId: 'o1', key: teamKey({ stale: true }) }];
	teams.teamKey.mockReturnValue({
		handle: 71,
		orgId: 'o1',
		via: 'member',
		keyId: 1,
		publicKey: b64(TEAM_PK),
	});
	items.vaults = [vaultInfo()];
	const server = fakeVault(2);
	rotationApi.getRekey.mockResolvedValue({
		fromKeyId: 1,
		toKeyId: 2,
		orphaned: false,
		stale: true,
		recipients: [{ memberId: 'm1', keyId: 1, publicKey: b64(MEMBER_PK) }],
		teams: [{ teamId: 't1', keyId: 1, publicKey: b64(TEAM_PK) }],
		vaults: [{ id: 'v1', keyVersion: 1 }],
	});
	rotationApi.getTeamRotation.mockResolvedValue({
		fromKeyId: 1,
		toKeyId: 2,
		recipients: [
			{
				granteeType: 'member',
				granteeId: 'm1',
				keyId: 1,
				publicKey: b64(MEMBER_PK),
			},
			{
				granteeType: 'org',
				granteeId: 'o1',
				keyId: 1,
				publicKey: b64(ORG_PK),
			},
		],
		vaults: [{ id: 'v1', keyVersion: 1 }],
	});
	// Each step reloads; the reload shows the key as rotated.
	items.load.mockImplementation(async () => {
		if (rotationApi.rotateTeam.mock.calls.length) orgs.orgs = [org()];
		else
			orgs.orgs = [
				org({
					teams: [
						{
							id: 't1',
							kind: 'custom',
							isMember: true,
							key: teamKey({ stale: true }),
						},
					],
				}),
			];
	});
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	// Rekey, reload, team rotation, reload, vault start: in this order.
	const at = (fn: { mock: { invocationCallOrder: number[] } }, n = 0) =>
		fn.mock.invocationCallOrder.at(n) ?? -1;
	const order = [
		at(rotationApi.rekey),
		at(items.load),
		at(rotationApi.rotateTeam),
		at(items.load, 1),
		at(rotationApi.startRotation),
	];
	expect(order[0]).toBeGreaterThan(0);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	const rekeyBody = rotationApi.rekey.mock.calls[0][1] as {
		publicKey: string;
	};
	expect(rekeyBody).toMatchObject({
		keyId: 2,
		grants: [{ memberId: 'm1', envelope: `ow-${MEMBER_PK[0]}` }],
		teamOrgGrants: [{ teamId: 't1' }],
		vaultOrgGrants: [{ vaultId: 'v1', keyVersion: 1 }],
	});
	// The team key and the vault key go to the client's own new pair.
	const pair = rekeyBody.publicKey;
	expect(crypto.wrapTeamKey).toHaveBeenCalledWith(
		71,
		expect.any(Uint8Array),
		't1',
		1,
		'org',
		'o1'
	);
	expect(b64(crypto.wrapTeamKey.mock.calls[0][1] as Uint8Array)).toBe(pair);
	expect(
		crypto.wrapVaultKey.mock.calls.some(
			(c: unknown[]) => b64(c[1] as Uint8Array) === pair
		)
	).toBe(true);
	expect(rotationApi.rotateTeam.mock.calls[0][1]).toMatchObject({
		fromKeyId: 1,
		toKeyId: 2,
		vaultGrants: [{ vaultId: 'v1', keyVersion: 1 }],
	});
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(server.rotating).toBeNull();
	expect(handles.size).toBe(0);

	// A client that cannot rekey (no org key here): team and vault answer
	// RO-ORD and simply wait.
	freshPinia();
	vi.clearAllMocks();
	orgs.orgs = [staleOrg];
	orgs.openedOrgKey.mockReturnValue(undefined);
	teams.list = [{ id: 't1', orgId: 'o1', key: teamKey({ stale: true }) }];
	rotationApi.getTeamRotation.mockRejectedValue(apiError('RO-ORD'));
	rotationApi.getRotation.mockRejectedValue(apiError('RO-ORD'));
	const waiting = useRotationStore();
	await waiting.run();
	expect(rotationApi.getRekey).not.toHaveBeenCalled();
	expect(rotationApi.getTeamRotation).toHaveBeenCalledWith('t1');
	expect(rotationApi.getRotation).toHaveBeenCalledWith('v1');
	expect(rotationApi.rotateTeam).not.toHaveBeenCalled();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
	expect(waiting.lastError).toBeNull();
	expect(waiting.running).toBe(false);
});

test('vault rotation wraps the new vault key only to recipients whose public keys match the sync/members list; a manipulated recipient set is refused without POST', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(1);
	await useRotationStore().run();
	const body = rotationApi.startRotation.mock.calls[0][1] as object;
	expect(body).toEqual({
		fromVersion: 1,
		toVersion: 2,
		name: 'sealed-name',
		grants: [
			// Own: the membership key as opened (publicKeyOf 20).
			{
				granteeType: 'member',
				granteeId: 'm1',
				role: 'manage',
				keyId: 1,
				envelope: `vw-${MEMBER_PK[0]}`,
			},
			{
				granteeType: 'member',
				granteeId: 'm2',
				role: 'write',
				keyId: 1,
				envelope: `vw-${OTHER_PK[0]}`,
			},
			{
				granteeType: 'team',
				granteeId: 't1',
				role: 'read',
				keyId: 1,
				envelope: `vw-${TEAM_PK[0]}`,
			},
			{
				granteeType: 'org',
				granteeId: 'o1',
				role: 'manage',
				keyId: 1,
				envelope: `vw-${ORG_PK[0]}`,
			},
		],
	});
	expect(crypto.publicKeyOf).toHaveBeenCalledWith(20);
	expect(crypto.sealVaultName).toHaveBeenCalledWith(
		expect.any(Number),
		'v1',
		2,
		'Shared'
	);
	expect(server.rotating).toBeNull();

	const evil = b64(EVIL_PK);
	const forged: [string, (r: RotationInfo['recipients']) => void][] = [
		['member key not the listed one', (r) => (r[1].publicKey = evil)],
		['member keyId not the listed one', (r) => (r[1].keyId = 2)],
		['member not in the list', (r) => (r[1].granteeId = 'm9')],
		[
			// List and set agree, but the own key as opened here differs.
			'own key not the opened one',
			(r) => {
				r[0].publicKey = evil;
				orgApi.listMembers.mockResolvedValue([
					{
						memberId: 'm1',
						role: 'owner',
						key: { keyId: 1, publicKey: evil },
					},
					{
						memberId: 'm2',
						role: 'member',
						key: { keyId: 1, publicKey: b64(OTHER_PK) },
					},
				]);
			},
		],
		['team key not the sync one', (r) => (r[2].publicKey = evil)],
		['team of another org', (r) => (r[2].granteeId = 't9')],
		['org key not the opened one', (r) => (r[3].publicKey = evil)],
		['org id of another org', (r) => (r[3].granteeId = 'o2')],
		[
			'unknown grantee type',
			(r) => (r[1].granteeType = 'user' as 'member'),
		],
		['grantee twice', (r) => r.push({ ...r[1] })],
	];
	for (const [name, forge] of forged) {
		freshPinia();
		vi.clearAllMocks();
		fakeVault(1).recipients = recipients();
		const manipulated = recipients();
		forge(manipulated);
		rotationApi.getRotation.mockResolvedValue({
			fromVersion: 1,
			toVersion: 2,
			rotating: null,
			recipients: manipulated,
			remaining: 1,
		});
		const rotation = useRotationStore();
		await rotation.run();
		expect(rotationApi.startRotation, name).not.toHaveBeenCalled();
		expect(rotationApi.putRotationGrants, name).not.toHaveBeenCalled();
		expect(crypto.wrapVaultKey, name).not.toHaveBeenCalled();
		expect((rotation.lastError as Error)?.message, name).toBe(
			'ROTATION_RECIPIENTS'
		);
		orgApi.listMembers.mockResolvedValue([
			{
				memberId: 'm1',
				role: 'owner',
				key: { keyId: 1, publicKey: b64(MEMBER_PK) },
			},
			{
				memberId: 'm2',
				role: 'member',
				key: { keyId: 1, publicKey: b64(OTHER_PK) },
			},
		]);
	}

	// A private vault (opened with the user key) never rotates, whatever its
	// labels say; neither does one this client does not manage.
	freshPinia();
	vi.clearAllMocks();
	items.vaults = [
		vaultInfo({ id: 'v-private', orgId: null }),
		vaultInfo({ id: 'v-write', role: 'write' }),
	];
	await useRotationStore().run();
	expect(rotationApi.getRotation).not.toHaveBeenCalled();
	// A rotation the last sync showed has finished elsewhere: no new one.
	freshPinia();
	items.vaults = [
		vaultInfo({
			keyStale: false,
			rotating: { by: 'u2', heartbeatAt: '2026-12-10T00:00:00Z' },
		}),
	];
	await useRotationStore().run();
	expect(rotationApi.getRotation).toHaveBeenCalledWith('v1');
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
});

test('items are resealed in the worker: no plaintext item reaches JS during rotation (cryptoApi spy: openItem never called)', async () => {
	items.vaults = [vaultInfo()];
	fakeVault(3, { history: 2 });
	await useRotationStore().run();
	expect(crypto.openItem).not.toHaveBeenCalled();
	const [vaultId, batch] = rotationApi.rotateItems.mock.calls[0] as [
		string,
		RotationItem[],
	];
	expect(vaultId).toBe('v1');
	expect(batch).toHaveLength(3);
	expect(batch[0]).toEqual({
		id: 'i0000',
		revision: 1,
		vaultKeyVersion: 2,
		itemKey: 'sealed-ik',
		itemKeyVersion: 2,
		data: 're-data-i0000',
		history: [
			{ revision: 1, data: 're-h0-data-i0000', itemKeyVersion: 2 },
			{ revision: 2, data: 're-h1-data-i0000', itemKeyVersion: 2 },
		],
	});
	// The old item key opens with the old vault key (fromGrant) …
	const [oldVault, envelope, , oldVersion] = crypto.openItemKey.mock
		.calls[0] as unknown[];
	expect([envelope, oldVersion]).toEqual(['ik-i0000', 1]);
	// … the new one is sealed under the new vault key and version.
	const [newVault, newItemKey, , newVersion] = crypto.sealItemKey.mock
		.calls[0] as unknown[];
	expect(newVault).not.toBe(oldVault);
	expect(newVersion).toBe(2);
	const oldItemKey = (await crypto.openItemKey.mock.results[0]
		.value) as number;
	expect(crypto.resealItemBlob).toHaveBeenCalledWith(
		oldItemKey,
		newItemKey,
		'data-i0000',
		'i0000',
		1,
		2,
		1
	);
	expect(crypto.resealItemBlob).toHaveBeenCalledTimes(9);
	expect(handles.size).toBe(0);
});

test('batches of 50 with a tick between; progress counts; lock stops after the current batch and releases handles', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	items.vaults = [vaultInfo()];
	fakeVault(170, { history: 0 });
	const rotation = useRotationStore();
	const running = rotation.run();
	await flush();
	// One batch, then the engine waits for the next tick.
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(1);
	expect(rotationApi.rotateItems.mock.calls[0][1]).toHaveLength(50);
	expect(rotation.progress).toEqual({
		kind: 'vault',
		id: 'v1',
		done: 50,
		total: 170,
	});
	expect(rotation.running).toBe(true);
	vi.runOnlyPendingTimers();
	await flush();
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(2);
	expect(rotation.progress).toMatchObject({ done: 100, total: 170 });

	// Locked while the third batch is in flight: it lands, nothing follows.
	rotationApi.rotateItems.mockImplementationOnce(async (_id, batch) => {
		rotation.clear();
		return {
			conflicts: [],
			remaining: 170 - 100 - (batch as RotationItem[]).length,
		};
	});
	const syncs = api.sync.mock.calls.length;
	vi.runOnlyPendingTimers();
	await flush();
	vi.runOnlyPendingTimers();
	await flush();
	await running;
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(3);
	expect(api.sync).toHaveBeenCalledTimes(syncs + 1);
	expect(rotationApi.completeRotation).not.toHaveBeenCalled();
	expect(rotation.progress).toBeNull();
	expect(rotation.running).toBe(false);
	expect(handles.size).toBe(0);
});

test('conflicts are retried after a resync; complete only when remaining is 0', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(3, { history: 0 });
	// i0001 is saved elsewhere while the first batch goes out, and again
	// while the retry goes out: no progress, so no complete.
	server.conflicts = ['i0001'];
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(2);
	expect(rotationApi.rotateItems.mock.calls[1][1]).toEqual([
		expect.objectContaining({ id: 'i0001', revision: 2 }),
	]);
	expect(rotationApi.completeRotation).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();
	expect(server.rotating).not.toBeNull();

	// The next pass resumes (own rotation), fills the grants, retries i0001
	// with its new revision and completes.
	server.conflicts = [];
	items.vaults = [
		vaultInfo({
			keyVersion: 2,
			keyStale: false,
			rotating: server.rotating,
		}),
	];
	await rotation.run();
	expect(rotationApi.startRotation).toHaveBeenLastCalledWith('v1', {
		fromVersion: 1,
		toVersion: 2,
	});
	expect(rotationApi.putRotationGrants).toHaveBeenCalledTimes(1);
	expect(rotationApi.rotateItems.mock.calls[2][1]).toEqual([
		expect.objectContaining({ id: 'i0001', revision: 3 }),
	]);
	expect(rotationApi.completeRotation).toHaveBeenCalledTimes(1);
	expect(server.rotating).toBeNull();
	expect(handles.size).toBe(0);
});

test('RO-RUN with a fresh heartbeat waits; with a stale heartbeat takes over and fills missing grants', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const server = fakeVault(2, { history: 0 });
	// Another manager started: the vault is at version 2, both grants exist.
	server.keyVersion = 2;
	server.rotating = {
		by: 'u2',
		heartbeatAt: new Date(Date.now() - 60_000).toISOString(),
	};
	items.vaults = [
		vaultInfo({
			keyVersion: 2,
			keyStale: false,
			rotating: server.rotating,
		}),
	];
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
	expect(rotationApi.rotateItems).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();
	// The start itself may answer RO-RUN (clock skew): wait as well.
	server.rotating.heartbeatAt = new Date(
		Date.now() - 11 * 60_000
	).toISOString();
	rotationApi.startRotation.mockRejectedValueOnce(apiError('RO-RUN'));
	await rotation.run();
	expect(rotationApi.rotateItems).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();

	// Ten minutes without a heartbeat: take over with the same versions, no
	// new key, the full grant set for the key the sync opens, then go on.
	await rotation.run();
	expect(rotationApi.startRotation).toHaveBeenLastCalledWith('v1', {
		fromVersion: 1,
		toVersion: 2,
	});
	expect(crypto.newSymmetricKey).toHaveBeenCalledTimes(2);
	const [, fill] = rotationApi.putRotationGrants.mock.calls[0] as [
		string,
		{ toVersion: number; grants: { granteeId: string }[] },
	];
	expect(fill.toVersion).toBe(2);
	expect(fill.grants.map((g) => g.granteeId)).toEqual([
		'm1',
		'm2',
		't1',
		'o1',
	]);
	// Wrapped is the key the sync's version-2 grant opens.
	const opened = (await items.openVaultKeys.mock.results[0].value) as {
		key: { handle: number; version: number };
	};
	expect(opened.key.version).toBe(2);
	expect(crypto.wrapVaultKey).toHaveBeenCalledWith(
		opened.key.handle,
		MEMBER_PK,
		'v1',
		2
	);
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(server.rotating).toBeNull();
	expect(handles.size).toBe(0);
});

test('a 1000-item fake vault rotates with bounded memory (at most one batch of ciphertext held)', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	items.vaults = [vaultInfo()];
	fakeVault(1000, { history: 2 });
	// Resealed blobs not yet handed to the server.
	let held = 0;
	let most = 0;
	crypto.resealItemBlob.mockImplementation(async (_a, _b, data: string) => {
		most = Math.max(most, ++held);
		return `re-${data}`;
	});
	rotationApi.rotateItems.mockImplementation(
		((original) => async (id: string, batch: RotationItem[]) => {
			held -= batch.reduce((n, e) => n + 1 + e.history.length, 0);
			return original(id, batch) as Promise<unknown>;
		})(rotationApi.rotateItems.getMockImplementation()!)
	);
	const running = useRotationStore().run();
	while (!rotationApi.completeRotation.mock.calls.length) {
		await flush();
		vi.runOnlyPendingTimers();
	}
	await running;
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(20);
	for (const batch of batches()) expect(batch.length).toBeLessThanOrEqual(50);
	expect(most).toBe(50 * 3);
	expect(held).toBe(0);
	expect(handles.size).toBe(0);

	// Batches are packed by bytes too: 1 MiB items go three at a time.
	freshPinia();
	vi.clearAllMocks();
	const big = 'x'.repeat(1024 * 1024);
	fakeVault(7, { history: 0, data: () => big });
	const packed = useRotationStore().run();
	while (!rotationApi.completeRotation.mock.calls.length) {
		await flush();
		vi.runOnlyPendingTimers();
	}
	await packed;
	expect(batches().map((batch) => batch.length)).toEqual([3, 3, 1]);
});
