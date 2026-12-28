import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type {
	PendingItem,
	RotationInfo,
	RotationItem,
} from '../lib/rotationApi';
import type { VaultDto } from '../lib/vaultApi';

const MEMBER_PK = new Uint8Array(32).fill(3);
const ORG_PK = new Uint8Array(32).fill(4);
const OTHER_PK = new Uint8Array(32).fill(5);
const TEAM_PK = new Uint8Array(32).fill(8);
const EVIL_PK = new Uint8Array(32).fill(9);
const ACCOUNT_PK = new Uint8Array(32).fill(6);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) =>
	Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const crypto = vi.hoisted(() => ({
	newKeyPair: vi.fn(),
	newSymmetricKey: vi.fn(),
	publicKeyOf: vi.fn(),
	unwrapVaultKey: vi.fn(),
	wrapOrgKey: vi.fn(),
	wrapTeamKey: vi.fn(),
	wrapVaultKey: vi.fn(),
	unwrapOrgKey: vi.fn(),
	unwrapTeamKey: vi.fn(),
	unwrapServiceAccountKey: vi.fn(),
	wrapServiceAccountKey: vi.fn(),
	wrapMembershipKey: vi.fn(),
	wrapMembershipRecovery: vi.fn(),
	sealVaultName: vi.fn(),
	openVaultName: vi.fn(),
	openVaultIcon: vi.fn(),
	sealVaultIcon: vi.fn(),
	openVaultFolders: vi.fn(),
	resealVaultFolders: vi.fn(),
	sealVaultKeyLink: vi.fn(),
	openVaultKeyLink: vi.fn(),
	openItemKey: vi.fn(),
	sealItemKey: vi.fn(),
	resealItemBlob: vi.fn(),
	resealItemOrgMeta: vi.fn(),
	resealAttachmentMeta: vi.fn(),
	openItemOrgMeta: vi.fn(),
	openItem: vi.fn(),
	releaseKey: vi.fn(),
	wrapItemGrant: vi.fn(),
}));
const rotationApi = vi.hoisted(() => ({
	getRotation: vi.fn(),
	startRotation: vi.fn(),
	pendingItems: vi.fn(),
	rotateItems: vi.fn(),
	putRotationGrants: vi.fn(),
	completeRotation: vi.fn(),
	getTeamRotation: vi.fn(),
	rotateTeam: vi.fn(),
	getRekey: vi.fn(),
	rekey: vi.fn(),
	getItemRotation: vi.fn(),
	rotateItemKey: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	itemHistory: vi.fn(),
	people: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({
	listMembers: vi.fn(),
	membershipEnvelopes: vi.fn(),
	rotateMembershipKey: vi.fn(),
	stageMembershipVaultGrants: vi.fn(),
}));
// The stores the engine reads, as plain fakes; `openVaultKeys` is the real
// one (wired up below), so the vault key link rules run for real.
const items = vi.hoisted(() => ({
	vaults: [] as object[],
	dataVaults: [] as object[],
	// Item ids a revoked item grant left stale, and the items by id.
	staleItems: new Set<string>(),
	items: new Map<string, { vaultId: string }>(),
	unreadable: new Map<string, { vaultId: string }>(),
	openVaultKeys: vi.fn(),
	load: vi.fn(),
}));
const orgs = vi.hoisted(() => ({
	orgs: [] as object[],
	openedOrgKey: vi.fn(),
	membershipHandle: vi.fn(),
	orgKeyHandle: vi.fn(),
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
// The open account key: handle 10 with the verified public key ACCOUNT_PK;
// `accountRotating` while an account key rotation runs.
const vaultState = vi.hoisted(() => ({ accountRotating: false }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		get accountRotating() {
			return vaultState.accountRotating;
		},
		withProof: <T>(action: () => Promise<T>) => action(),
		unlockedKeys: () => ({
			handle: 10,
			publicKey: ACCOUNT_PK,
			keyId: 1,
			dataKeyWrap: null,
		}),
	}),
}));

import { useRotationStore } from './rotation';
import { useSessionStore } from './session';

const realItems = await vi.importActual<typeof import('./items')>('./items');

const apiError = (code: string, status = 409, body: object = {}) =>
	Object.assign(new Error(code), { code, status, body: { code, ...body } });
// Settles every promise chain that does not wait on a (fake) timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));
// The item batches the engine sent.
const batches = () =>
	rotationApi.rotateItems.mock.calls.map(
		(c) => (c as [string, RotationItem[]])[1]
	);

/// A small key world for the worker fake: every handle names the key it
/// holds. A grant envelope is the name of the key it opens to; a link is
/// `link:<old>:<new>` and opens only with the key named <old>.
let names: Map<number, string>;
let handles: Set<number>;
const nameOf = (h: unknown) => names.get(h as number) ?? `?${String(h)}`;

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
const members = () => [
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
];

/// A fake server for one vault v1 of org o1 with `count` items, each with
/// `history` versions; the vault key of version 1 is "K1". Items are made
/// on the fly from a small state per id, so that a large vault stays light.
function fakeVault(
	count: number,
	{
		history = 1,
		data = (id: string) => `data-${id}`,
		// A private vault of u1, its grant wrapped to the account key.
		own = false,
	} = {}
) {
	const state = new Map(
		Array.from({ length: count }, (_, n) => [
			`i${String(n).padStart(4, '0')}`,
			{
				revision: 1,
				vaultKeyVersion: 1,
				itemKeyVersion: 1,
				history,
				orgMeta: null as PendingItem['orgMeta'],
				attachments: [] as string[],
			},
		])
	);
	const server = {
		state,
		keyVersion: 1,
		keyStale: true,
		name: 'name:K1',
		rotating: null as null | { by: string; heartbeatAt: string },
		// The new key's link and what the sync hands out as its grant.
		link: null as string | null,
		grant: null as string | null,
		recipients: own
			? [
					{
						granteeType: 'user',
						granteeId: 'u1',
						role: 'manage',
						keyId: 1,
						publicKey: b64(ACCOUNT_PK),
					},
				]
			: recipients(),
		// Item ids the next batch reports as conflicts (edited meanwhile).
		conflicts: [] as string[],
		// Starts the server pretends came from elsewhere (a second tab).
		otherStart: null as string | null,
		// An item whose history the server keeps on another item key.
		broken: null as string | null,
		// An item whose attachment came after the next page was read.
		attachedLater: null as string | null,
		pending: () =>
			[...state].filter(
				([, i]) => i.vaultKeyVersion < server.toVersion()
			),
		toVersion: () =>
			server.rotating ? server.keyVersion : server.keyVersion + 1,
		remaining: () => server.pending().length,
	};
	rotationApi.getRotation.mockImplementation(async () => ({
		fromVersion: server.toVersion() - 1,
		toVersion: server.toVersion(),
		name: server.name,
		keyStale: server.keyStale,
		rotating: server.rotating && { ...server.rotating, link: server.link },
		recipients: server.recipients,
		remaining: server.remaining(),
	}));
	rotationApi.startRotation.mockImplementation(
		async (_id: string, body: { name?: string; link?: string }) => {
			if (!server.rotating) {
				if (!body.name || !body.link) throw apiError('V-IP', 400);
				server.keyVersion++;
				server.link = server.otherStart ?? body.link;
				server.grant = server.link.split(':')[2]!;
				server.name = body.name;
				server.keyStale = false;
			}
			server.rotating = {
				by: 'u1',
				heartbeatAt: new Date().toISOString(),
			};
		}
	);
	rotationApi.pendingItems.mockImplementation(
		async (_id: string, after?: string) => ({
			items: server
				.pending()
				.filter(([id]) => !after || id > after)
				.slice(0, 50)
				.map(([id, i]): PendingItem => ({
					id,
					revision: i.revision,
					itemKey: `ik-under-K${i.vaultKeyVersion}`,
					itemKeyVersion: i.itemKeyVersion,
					vaultKeyVersion: i.vaultKeyVersion,
					schemaVersion: 1,
					data: data(id),
					history: Array.from({ length: i.history }, (_, n) => ({
						revision: n + 1,
						// A broken item keeps history on another item key.
						itemKeyVersion:
							id === server.broken ? 9 : i.itemKeyVersion,
						schemaVersion: 1,
						data: `h${n}-${data(id)}`,
					})),
					orgMeta: i.orgMeta,
					...(i.attachments.length && {
						attachments: (id === server.attachedLater
							? ((server.attachedLater = null), [])
							: i.attachments
						).map((a) => ({
							id: a,
							meta: `m-${a}`,
							itemKeyVersion: i.itemKeyVersion,
						})),
					}),
				})),
			next: null,
		})
	);
	rotationApi.rotateItems.mockImplementation(
		async (_id: string, batch: RotationItem[]) => {
			const conflicts: string[] = [];
			for (const entry of batch) {
				const item = state.get(entry.id)!;
				const sent = entry.attachments?.map((a) => a.id) ?? [];
				if (sent.join() !== item.attachments.join())
					throw apiError('RO-ATT', 409, { itemId: entry.id });
			}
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
		server.link = null;
	});
	api.sync.mockImplementation(async () => ({
		vaults: [
			{
				id: 'v1',
				name: server.name,
				keyVersion: server.keyVersion,
				revision: 1,
				role: 'manage',
				grant: server.rotating
					? { envelope: server.grant!, keyVersion: server.keyVersion }
					: {
							envelope: `K${server.keyVersion}`,
							keyVersion: server.keyVersion,
						},
				travelSafe: false,
				approvalRequired: false,
				orgId: own ? null : 'o1',
				via: own ? 'user' : 'member',
				teamId: null,
				exposedAt: null,
				keyStale: server.keyStale,
				data: false,
				rotating: server.rotating && {
					...server.rotating,
					fromGrant: {
						envelope: `K${server.keyVersion - 1}`,
						keyVersion: server.keyVersion - 1,
					},
					link: server.link,
				},
			} satisfies VaultDto,
		],
		items: [],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	}));
	return server;
}

/// A rotation another client started: version 2 with key "K2".
function startedElsewhere(server: ReturnType<typeof fakeVault>, by = 'u2') {
	server.keyVersion = 2;
	server.keyStale = false;
	server.link = 'link:K1:K2';
	server.grant = 'K2';
	server.name = 'name:K2';
	server.rotating = {
		by,
		heartbeatAt: new Date(Date.now() - 11 * 60_000).toISOString(),
	};
	items.vaults = [
		vaultInfo({
			keyVersion: 2,
			keyStale: false,
			rotating: server.rotating,
		}),
	];
}

// A new pinia (a fresh rotation store) with the signed-in user u1.
const freshPinia = () => {
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
};

beforeEach(() => {
	vi.resetAllMocks();
	vaultState.accountRotating = false;
	freshPinia();
	names = new Map();
	handles = new Set();
	let next = 100;
	const open = (name: string) => {
		names.set(++next, name);
		handles.add(next);
		return next;
	};
	crypto.newSymmetricKey.mockImplementation(async () =>
		open(`own${next + 1}`)
	);
	crypto.newKeyPair.mockImplementation(async () => {
		const handle = open('pair');
		return { handle, publicKey: new Uint8Array(32).fill(handle % 256) };
	});
	crypto.unwrapVaultKey.mockImplementation(async (_p, envelope: string) => {
		if (envelope.startsWith('bad')) throw new Error('DECRYPT_FAILED');
		return open(envelope);
	});
	crypto.sealVaultKeyLink.mockImplementation(
		async (a: number, b: number) => `link:${nameOf(a)}:${nameOf(b)}`
	);
	crypto.openVaultKeyLink.mockImplementation(
		async (a: number, envelope: string) => {
			const [, from, to] = envelope.split(':');
			if (from !== nameOf(a)) throw new Error('DECRYPT_FAILED');
			return open(to);
		}
	);
	crypto.openVaultName.mockImplementation(
		async (k: number, _id, _v, envelope: string) => {
			if (envelope !== `name:${nameOf(k)}`)
				throw new Error('DECRYPT_FAILED');
			return 'Shared';
		}
	);
	crypto.sealVaultName.mockImplementation(
		async (k: number) => `name:${nameOf(k)}`
	);
	crypto.openItemKey.mockImplementation(
		async (vk: number, envelope: string) => {
			if (envelope !== `ik-under-${nameOf(vk)}`)
				throw new Error('DECRYPT_FAILED');
			return open('item');
		}
	);
	crypto.sealItemKey.mockImplementation(
		async (vk: number) => `ik-under-${nameOf(vk)}`
	);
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
	crypto.resealItemBlob.mockImplementation(
		async (_a, _b, data: string) => `re-${data}`
	);
	crypto.releaseKey.mockImplementation(async (h: number) => {
		handles.delete(h);
	});
	items.vaults = [];
	items.dataVaults = [];
	items.staleItems = new Set();
	items.items = new Map();
	items.unreadable = new Map();
	items.load.mockResolvedValue(undefined);
	rotationApi.rekey.mockResolvedValue(undefined);
	rotationApi.rotateTeam.mockResolvedValue(undefined);
	items.openVaultKeys.mockImplementation((v: VaultDto) =>
		realItems.useItemsStore().openVaultKeys(v)
	);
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
	orgApi.listMembers.mockResolvedValue(members());
});

afterEach(() => {
	vi.useRealTimers();
});

const sealedUnder = () =>
	crypto.sealItemKey.mock.calls.map((c: unknown[]) => nameOf(c[0]));

test('order: stale org key before stale team keys before keyStale vaults; vaults needing them wait (RO-ORD) instead of failing', async () => {
	const rotation = useRotationStore();
	const staleTeam = [
		{
			id: 't1',
			kind: 'custom',
			isMember: true,
			key: teamKey({ stale: true }),
		},
	];
	const staleOrg = org({
		orgKey: { ...org().orgKey, stale: true },
		teams: staleTeam,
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
		serviceAccounts: [],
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
		orgs.orgs = rotationApi.rotateTeam.mock.calls.length
			? [org()]
			: [org({ teams: staleTeam })];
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
		// Each names the membership key it is wrapped to.
		grants: [{ memberId: 'm1', keyId: 1, envelope: `ow-${MEMBER_PK[0]}` }],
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

	// A plain member of the team without the org key cannot rekey; team and
	// vault answer RO-ORD meanwhile and simply wait.
	freshPinia();
	vi.clearAllMocks();
	orgs.orgs = [org({ ...staleOrg, role: 'member' })];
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
	const body = rotationApi.startRotation.mock.calls[0][1] as {
		link: string;
		name: string;
	};
	const own = body.link.replace('link:K1:', '');
	expect(body).toEqual({
		fromVersion: 1,
		toVersion: 2,
		// The current name re-sealed, and the new key sealed under the old.
		name: `name:${own}`,
		link: `link:K1:${own}`,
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
	expect(own).toMatch(/^own/);
	expect(crypto.publicKeyOf).toHaveBeenCalledWith(20);
	// A fresh start rotates with its own key.
	expect(sealedUnder()).toEqual([own]);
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
					members()[1],
				]);
			},
		],
		['team key not the sync one', (r) => (r[2].publicKey = evil)],
		['team of another org', (r) => (r[2].granteeId = 't9')],
		['org key not the sync one', (r) => (r[3].publicKey = evil)],
		['org key id not the sync one', (r) => (r[3].keyId = 2)],
		[
			// (Not held here, so no rekey comes first.)
			'org key stale in the sync',
			() => {
				orgs.orgs = [org({ orgKey: { ...org().orgKey, stale: true } })];
				orgs.openedOrgKey.mockReturnValue(undefined);
			},
		],
		[
			'org key opened here is another one than the sync names',
			() => {
				orgs.openedOrgKey.mockReturnValue({
					handle: 30,
					keyId: 1,
					publicKey: evil,
					envelope: 'og',
				});
			},
		],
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
		orgs.orgs = [org()];
		orgs.openedOrgKey.mockReturnValue({
			handle: 30,
			keyId: 1,
			publicKey: b64(ORG_PK),
			envelope: 'og',
		});
		orgApi.listMembers.mockResolvedValue(members());
		const manipulated = recipients();
		forge(manipulated);
		fakeVault(1).recipients = manipulated;
		const rotation = useRotationStore();
		await rotation.run();
		expect(rotationApi.startRotation, name).not.toHaveBeenCalled();
		expect(rotationApi.putRotationGrants, name).not.toHaveBeenCalled();
		expect(crypto.wrapVaultKey, name).not.toHaveBeenCalled();
		expect((rotation.lastError as Error | null)?.message, name).toBe(
			'ROTATION_RECIPIENTS'
		);
	}

	// A plain member managing the vault (no org key here) rotates too: the
	// org grant goes to the org key the sync names.
	freshPinia();
	vi.clearAllMocks();
	orgs.orgs = [org({ role: 'member' })];
	orgs.openedOrgKey.mockReturnValue(undefined);
	fakeVault(1);
	await useRotationStore().run();
	expect(
		(rotationApi.startRotation.mock.calls[0][1] as { grants: object[] })
			.grants
	).toContainEqual(
		expect.objectContaining({
			granteeType: 'org',
			envelope: `vw-${ORG_PK[0]}`,
		})
	);
	expect(rotationApi.completeRotation).toHaveBeenCalled();

	// One this client does not manage never rotates (private vaults rotate
	// since 2c, see below).
	freshPinia();
	vi.clearAllMocks();
	orgs.orgs = [org()];
	items.vaults = [vaultInfo({ id: 'v-write', role: 'write' })];
	await useRotationStore().run();
	expect(rotationApi.getRotation).not.toHaveBeenCalled();
});

test('the picture of a vault is re-sealed with its key; one that does not open is dropped', async () => {
	items.vaults = [vaultInfo()];
	for (const opens of [true, false]) {
		rotationApi.startRotation.mockClear();
		fakeVault(1);
		const info = rotationApi.getRotation.getMockImplementation()!;
		rotationApi.getRotation.mockImplementation(async (id: string) => ({
			...((await info(id)) as object),
			icon: 'old-icon',
		}));
		if (opens) crypto.openVaultIcon.mockResolvedValue('data:x');
		else
			crypto.openVaultIcon.mockRejectedValue(new Error('DECRYPT_FAILED'));
		crypto.sealVaultIcon.mockResolvedValue('new-icon');
		await useRotationStore().run();
		const body = rotationApi.startRotation.mock.calls[0][1] as object;
		if (opens) expect(body).toMatchObject({ icon: 'new-icon' });
		else expect(body).not.toHaveProperty('icon');
	}
});

test('the folder tree moves to the new key unread, at its revision; one that does not decrypt is dropped, any other failure stops the start', async () => {
	items.vaults = [vaultInfo()];
	const start = async (reseal: () => Promise<string>) => {
		freshPinia();
		rotationApi.startRotation.mockClear();
		fakeVault(1);
		const info = rotationApi.getRotation.getMockImplementation()!;
		rotationApi.getRotation.mockImplementation(async (id: string) => ({
			...((await info(id)) as object),
			folders: 'old-tree',
			foldersRevision: 7,
		}));
		crypto.resealVaultFolders.mockImplementation(reseal);
		const rotation = useRotationStore();
		await rotation.run();
		return rotation;
	};
	const sent = () =>
		(rotationApi.startRotation.mock.calls[0]?.[1] as { folders?: object })
			?.folders;
	// A later client's tree, outside the format of this one: it goes along
	// unchanged, nobody reads it here.
	crypto.openVaultFolders.mockRejectedValue(new Error('ITEM_INVALID'));
	await start(async () => 'new-tree');
	expect(sent()).toEqual({ data: 'new-tree', revision: 7 });
	expect(crypto.openVaultFolders).not.toHaveBeenCalled();
	expect(crypto.resealVaultFolders).toHaveBeenCalledWith(
		expect.any(Number),
		expect.any(Number),
		'old-tree',
		'v1',
		1,
		2
	);
	const [from, to] = crypto.resealVaultFolders.mock.calls[0] as unknown[];
	expect(nameOf(from)).toBe('K1');
	expect(to).toBe(crypto.sealVaultKeyLink.mock.calls[0][1]);
	for (const code of ['DECRYPT_FAILED', 'INVALID_ENVELOPE']) {
		await start(() => Promise.reject(new Error(code)));
		expect(sent()).toEqual({ dropped: true, revision: 7 });
	}
	for (const code of ['UNKNOWN_KEY_HANDLE', 'ITEM_INVALID']) {
		const failed = await start(() => Promise.reject(new Error(code)));
		expect(rotationApi.startRotation).not.toHaveBeenCalled();
		expect((failed.lastError as Error).message).toBe(code);
	}
	expect(handles.size).toBe(0);
});

test('a tree changed since it was read (RO-FOLD) is read again, once', async () => {
	items.vaults = [vaultInfo()];
	fakeVault(1);
	let revision = 1;
	const info = rotationApi.getRotation.getMockImplementation()!;
	rotationApi.getRotation.mockImplementation(async (id: string) => ({
		...((await info(id)) as object),
		folders: `tree-${revision}`,
		foldersRevision: revision,
	}));
	crypto.resealVaultFolders.mockImplementation(
		async (_a, _b, text: string) => `re-${text}`
	);
	rotationApi.startRotation.mockImplementationOnce(async () => {
		revision = 2;
		throw apiError('RO-FOLD', 409);
	});
	const rotation = useRotationStore();
	await rotation.run();
	expect(
		rotationApi.startRotation.mock.calls.map(
			(c) => (c[1] as { folders: object }).folders
		)
	).toEqual([
		{ data: 're-tree-1', revision: 1 },
		{ data: 're-tree-2', revision: 2 },
	]);
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(rotation.lastError).toBeNull();
	expect(handles.size).toBe(0);

	// Again changed: the failure stays for the next pass.
	freshPinia();
	fakeVault(1);
	rotationApi.startRotation.mockClear();
	rotationApi.startRotation.mockRejectedValue(apiError('RO-FOLD', 409));
	const again = useRotationStore();
	await again.run();
	expect(rotationApi.startRotation).toHaveBeenCalledTimes(2);
	expect((again.lastError as Error).message).toBe('RO-FOLD');
	expect(handles.size).toBe(0);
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
	const own = sealedUnder()[0];
	expect(batch[0]).toEqual({
		id: 'i0000',
		revision: 1,
		vaultKeyVersion: 2,
		itemKey: `ik-under-${own}`,
		itemKeyVersion: 2,
		data: 're-data-i0000',
		history: [
			{ revision: 1, data: 're-h0-data-i0000', itemKeyVersion: 2 },
			{ revision: 2, data: 're-h1-data-i0000', itemKeyVersion: 2 },
		],
	});
	// The old item key opens with the old vault key …
	const [oldVault, envelope, , oldVersion] = crypto.openItemKey.mock
		.calls[0] as unknown[];
	expect([nameOf(oldVault), envelope, oldVersion]).toEqual([
		'K1',
		'ik-under-K1',
		1,
	]);
	// … the new one is sealed under the new vault key and version.
	const [, newItemKey, , newVersion] = crypto.sealItemKey.mock
		.calls[0] as unknown[];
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

test('rotation reseals org meta with the new item key', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(2, { history: 0 });
	server.state.get('i0000')!.orgMeta = {
		data: 'om-i0000',
		itemKeyVersion: 1,
		revision: 3,
	};
	crypto.resealItemOrgMeta.mockImplementation(
		async (_a, _b, data: string) => `re-${data}`
	);
	await useRotationStore().run();
	const [, batch] = rotationApi.rotateItems.mock.calls[0] as [
		string,
		RotationItem[],
	];
	// Under the new item key version, with the revision as read.
	expect(batch[0].orgMeta).toEqual({
		data: 're-om-i0000',
		itemKeyVersion: 2,
		revision: 3,
	});
	// An item without one sends none.
	expect(batch[1]).not.toHaveProperty('orgMeta');
	// The org meta moves inside the worker, like the item blob: the old item
	// key opens it, the new one seals it with the new AAD.
	const oldItemKey = (await crypto.openItemKey.mock.results[0]
		.value) as number;
	const [, newItemKey] = crypto.sealItemKey.mock.calls[0] as unknown[];
	expect(crypto.resealItemOrgMeta).toHaveBeenCalledExactlyOnceWith(
		oldItemKey,
		newItemKey,
		'om-i0000',
		'i0000',
		1,
		2
	);
	expect(crypto.openItemOrgMeta).not.toHaveBeenCalled();
	expect(handles.size).toBe(0);
});

test('an org meta that does not open is dropped and the rotation completes', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(2, { history: 0 });
	server.state.get('i0000')!.orgMeta = {
		data: 'om-broken',
		itemKeyVersion: 1,
		revision: 3,
	};
	// The core's codes for sealed data that does not open.
	crypto.resealItemOrgMeta
		.mockRejectedValueOnce(new Error('DECRYPT_FAILED'))
		.mockRejectedValueOnce(new Error('INVALID_ENVELOPE'));
	server.state.get('i0001')!.orgMeta = {
		data: 'om-bad-envelope',
		itemKeyVersion: 1,
		revision: 5,
	};
	const rotation = useRotationStore();
	await rotation.run();
	const [, batch] = rotationApi.rotateItems.mock.calls[0] as [
		string,
		RotationItem[],
	];
	// At the revision as read, without data: the server removes it.
	expect(batch[0].orgMeta).toEqual({ revision: 3, dropped: true });
	expect(batch[1].orgMeta).toEqual({ revision: 5, dropped: true });
	expect(batch[0].data).toBe('re-data-i0000');
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(rotation.lastError).toBeNull();
	expect(handles.size).toBe(0);
});

test('an org meta that fails to reseal for another reason is never dropped', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(2, { history: 0 });
	server.state.get('i0000')!.orgMeta = {
		data: 'om-i0000',
		itemKeyVersion: 1,
		revision: 3,
	};
	// A lock freed the handles, or the worker failed: the meta is readable.
	crypto.resealItemOrgMeta.mockRejectedValue(new Error('UNKNOWN_KEY_HANDLE'));
	const rotation = useRotationStore();
	await rotation.run();
	const sent = rotationApi.rotateItems.mock.calls.flatMap(
		(c) => c[1] as RotationItem[]
	);
	expect(sent.some((e) => e.orgMeta && 'dropped' in e.orgMeta)).toBe(false);
	expect(sent.map((e) => e.id)).not.toContain('i0000');
	expect((rotation.lastError as Error | null)?.message).toBe('ROTATION_ITEM');
	expect(rotationApi.completeRotation).not.toHaveBeenCalled();
	expect(handles.size).toBe(0);
});

test('batches of 50 with a 250 ms pause between; progress counts; lock stops after the current batch and releases handles', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	items.vaults = [vaultInfo()];
	fakeVault(170, { history: 0 });
	const rotation = useRotationStore();
	const running = rotation.run();
	await flush();
	// One batch, then the engine waits for the next tick.
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(1);
	expect(batches()[0]).toHaveLength(50);
	expect(rotation.progress).toEqual({
		kind: 'vault',
		id: 'v1',
		done: 50,
		total: 170,
	});
	expect(rotation.running).toBe(true);
	vi.advanceTimersByTime(249);
	await flush();
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(1);
	vi.advanceTimersByTime(1);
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
	const pages = rotationApi.pendingItems.mock.calls.length;
	vi.runOnlyPendingTimers();
	await flush();
	vi.runOnlyPendingTimers();
	await flush();
	await running;
	expect(rotationApi.rotateItems).toHaveBeenCalledTimes(3);
	// The next page was read before the pause; nothing after the lock.
	expect(rotationApi.pendingItems).toHaveBeenCalledTimes(pages);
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
	expect(batches()[1]).toEqual([
		expect.objectContaining({ id: 'i0001', revision: 2 }),
	]);
	expect(rotationApi.completeRotation).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();
	expect(server.rotating).not.toBeNull();

	// The next pass resumes (own rotation) with the key from the link,
	// fills the grants, retries i0001 with its new revision and completes.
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
	expect(batches()[2]).toEqual([
		expect.objectContaining({ id: 'i0001', revision: 3 }),
	]);
	expect(new Set(sealedUnder()).size).toBe(1);
	expect(rotationApi.completeRotation).toHaveBeenCalledTimes(1);
	expect(server.rotating).toBeNull();
	expect(handles.size).toBe(0);
});

test('RO-RUN with a fresh heartbeat waits; with a stale heartbeat takes over and fills missing grants', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	const server = fakeVault(2, { history: 0 });
	startedElsewhere(server);
	server.rotating!.heartbeatAt = new Date(Date.now() - 60_000).toISOString();
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
	expect(rotationApi.rotateItems).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();
	// The start itself may answer RO-RUN (clock skew): wait as well.
	server.rotating!.heartbeatAt = new Date(
		Date.now() - 11 * 60_000
	).toISOString();
	rotationApi.startRotation.mockRejectedValueOnce(apiError('RO-RUN'));
	await rotation.run();
	expect(rotationApi.rotateItems).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();

	// Ten minutes without a heartbeat: take over with the same versions, no
	// new vault key, the full grant set for the key of the link, then go on.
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
	expect(
		crypto.wrapVaultKey.mock.calls.map((c: unknown[]) => nameOf(c[0]))
	).toEqual(['K2', 'K2', 'K2', 'K2']);
	expect(sealedUnder()).toEqual(['K2', 'K2']);
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(server.rotating).toBeNull();
	expect(handles.size).toBe(0);
});

test('the new vault key comes only from the link: a new-version grant that does not open is ignored, a forged link or a grant to another key stops the rotation without POST; a start that lost to another tab sends no batch', async () => {
	// The server hands out a broken new-version grant: the link still opens
	// with the old key, and grants and items go to that key.
	let server = fakeVault(2, { history: 0 });
	startedElsewhere(server);
	server.grant = 'bad-grant';
	await useRotationStore().run();
	expect(
		crypto.wrapVaultKey.mock.calls.map((c: unknown[]) => nameOf(c[0]))
	).toEqual(['K2', 'K2', 'K2', 'K2']);
	expect(sealedUnder()).toEqual(['K2', 'K2']);
	expect(rotationApi.completeRotation).toHaveBeenCalled();
	expect(handles.size).toBe(0);

	for (const [name, forge, code] of [
		[
			// A link the old key does not open (the server's own key).
			'forged link',
			(s: typeof server) => {
				s.link = 'link:EVIL:K9';
				s.grant = 'K9';
			},
			'ROTATION_KEY_MISSING',
		],
		[
			// The link is genuine, the grant opens to another key.
			'grant to another key',
			(s: typeof server) => {
				s.grant = 'K9';
			},
			'ROTATION_KEY_MISMATCH',
		],
	] as const) {
		freshPinia();
		vi.clearAllMocks();
		server = fakeVault(2, { history: 0 });
		startedElsewhere(server);
		forge(server);
		const rotation = useRotationStore();
		await rotation.run();
		expect(rotationApi.startRotation, name).not.toHaveBeenCalled();
		expect(rotationApi.putRotationGrants, name).not.toHaveBeenCalled();
		expect(rotationApi.rotateItems, name).not.toHaveBeenCalled();
		expect(crypto.sealItemKey, name).not.toHaveBeenCalled();
		expect((rotation.lastError as Error | null)?.message, name).toBe(code);
		expect(handles.size, name).toBe(0);
	}

	// Another tab of this user started first: the server took this start
	// as a resume and kept the other key. No batch with the own key.
	freshPinia();
	vi.clearAllMocks();
	items.vaults = [vaultInfo()];
	server = fakeVault(2, { history: 0 });
	server.otherStart = 'link:K1:K2';
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.startRotation).toHaveBeenCalledTimes(1);
	expect(rotationApi.rotateItems).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();
	expect(handles.size).toBe(0);
});

test('an orphaned org key is replaced by a manager without the old one: wrapped to the listed managers, team keys opened here move along, no vault grants', async () => {
	orgs.orgs = [org({ orgKey: { ...org().orgKey, grant: null } })];
	orgs.openedOrgKey.mockReturnValue(undefined);
	teams.teamKey.mockImplementation((id: string) =>
		id === 't1'
			? {
					handle: 71,
					orgId: 'o1',
					via: 'member',
					keyId: 1,
					publicKey: b64(TEAM_PK),
				}
			: undefined
	);
	const info = {
		fromKeyId: 1,
		toKeyId: 2,
		orphaned: false,
		stale: false,
		recipients: [{ memberId: 'm1', keyId: 1, publicKey: b64(MEMBER_PK) }],
		teams: [
			{ teamId: 't1', keyId: 1, publicKey: b64(TEAM_PK) },
			{ teamId: 't2', keyId: 1, publicKey: b64(TEAM_PK) },
		],
		vaults: [{ id: 'v1', keyVersion: 1 }],
		serviceAccounts: [],
	};
	// Someone still holds it: wait for the org_key request instead.
	rotationApi.getRekey.mockResolvedValue(info);
	await useRotationStore().run();
	expect(rotationApi.getRekey).toHaveBeenCalledWith('o1');
	expect(rotationApi.rekey).not.toHaveBeenCalled();

	freshPinia();
	rotationApi.getRekey.mockResolvedValue({ ...info, orphaned: true });
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	const [orgId, body] = rotationApi.rekey.mock.calls[0] as [
		string,
		{ teamOrgGrants: { teamId: string }[] },
	];
	expect(orgId).toBe('o1');
	expect(body).toMatchObject({
		keyId: 2,
		grants: [{ memberId: 'm1', envelope: `ow-${MEMBER_PK[0]}` }],
		vaultOrgGrants: [],
	});
	// Only the team key opened here (t1) moves along.
	expect(body.teamOrgGrants.map((g) => g.teamId)).toEqual(['t1']);
	expect(api.sync).not.toHaveBeenCalled();
	expect(items.load).toHaveBeenCalled();
	expect(handles.size).toBe(0);

	// A plain member listed as recipient is refused.
	freshPinia();
	vi.clearAllMocks();
	rotationApi.getRekey.mockResolvedValue({
		...info,
		orphaned: true,
		recipients: [
			...info.recipients,
			{ memberId: 'm2', keyId: 1, publicKey: b64(OTHER_PK) },
		],
	});
	const refusing = useRotationStore();
	await refusing.run();
	expect(rotationApi.rekey).not.toHaveBeenCalled();
	expect((refusing.lastError as Error | null)?.message).toBe(
		'ROTATION_RECIPIENTS'
	);
});

test('an org with automation accounts rotates its org key: each account key moves from the old org key to the new one', async () => {
	orgs.orgs = [org({ orgKey: { ...org().orgKey, stale: true }, teams: [] })];
	const info = {
		fromKeyId: 1,
		toKeyId: 2,
		orphaned: false,
		stale: true,
		recipients: [{ memberId: 'm1', keyId: 1, publicKey: b64(MEMBER_PK) }],
		teams: [],
		vaults: [],
		serviceAccounts: [
			{ accountId: 'sa1', orgKeyId: 1, envelope: 'sw1' },
			{ accountId: 'sa2', orgKeyId: 1, envelope: 'sw2' },
		],
	};
	rotationApi.getRekey.mockResolvedValue(info);
	let next = 500;
	crypto.unwrapServiceAccountKey.mockImplementation(
		async (orgKey: number, envelope: string) => {
			names.set(++next, `account:${nameOf(orgKey)}:${envelope}`);
			handles.add(next);
			return next;
		}
	);
	names.set(30, 'org1');
	crypto.wrapServiceAccountKey.mockImplementation(
		async (account: number, to: Uint8Array, orgId: string, keyId: number) =>
			`saw:${nameOf(account)}:${b64(to)}:${orgId}:${keyId}`
	);
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	const body = rotationApi.rekey.mock.calls[0][1] as {
		publicKey: string;
		serviceAccountWraps: unknown;
	};
	// Opened with the old org key this client holds, as wrapped to key 1;
	// wrapped to the new pair as key 2.
	expect(crypto.unwrapServiceAccountKey).toHaveBeenCalledWith(
		30,
		'sw1',
		'o1',
		1
	);
	expect(body.serviceAccountWraps).toEqual([
		{
			accountId: 'sa1',
			envelope: `saw:account:org1:sw1:${body.publicKey}:o1:2`,
		},
		{
			accountId: 'sa2',
			envelope: `saw:account:org1:sw2:${body.publicKey}:o1:2`,
		},
	]);
	// Every opened account key is released again.
	expect([...handles].filter((h) => h > 500)).toEqual([]);

	// A wrap to another org key than the one held here: no rekey that the
	// server would refuse (RO-SET), but an error.
	freshPinia();
	rotationApi.rekey.mockClear();
	rotationApi.getRekey.mockResolvedValue({
		...info,
		serviceAccounts: [{ accountId: 'sa1', orgKeyId: 2, envelope: 'sw1' }],
	});
	const refusing = useRotationStore();
	await refusing.run();
	expect(rotationApi.rekey).not.toHaveBeenCalled();
	expect((refusing.lastError as Error | null)?.message).toBe(
		'ROTATION_KEY_MISSING'
	);
});

test('a name that does not open, a vault no longer stale, RO-VER after someone else rotated the team, and an item that cannot move', async () => {
	// M1: the current name does not open: no start.
	items.vaults = [vaultInfo()];
	let server = fakeVault(1);
	server.name = 'name:SOMEONE';
	let rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
	expect((rotation.lastError as Error | null)?.message).toBe('ROTATION_NAME');
	expect(handles.size).toBe(0);

	// M3: the server says the vault is no longer stale: no start.
	freshPinia();
	vi.clearAllMocks();
	server = fakeVault(1);
	server.keyStale = false;
	rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.getRotation).toHaveBeenCalled();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
	expect(rotation.lastError).toBeNull();

	// M4: the team key moved on meanwhile (RO-VER, GET shows keyId 2):
	// someone else rotated it, no error. While it did not move, RO-VER is.
	freshPinia();
	vi.clearAllMocks();
	items.vaults = [];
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
	teams.list = [{ id: 't1', orgId: 'o1', key: teamKey({ stale: true }) }];
	teams.teamKey.mockReturnValue({
		handle: 71,
		orgId: 'o1',
		via: 'member',
		keyId: 1,
		publicKey: b64(TEAM_PK),
	});
	const teamInfo = (fromKeyId: number) => ({
		fromKeyId,
		toKeyId: fromKeyId + 1,
		recipients: [
			{
				granteeType: 'member',
				granteeId: 'm1',
				keyId: 1,
				publicKey: b64(MEMBER_PK),
			},
		],
		vaults: [],
	});
	rotationApi.getTeamRotation
		.mockResolvedValueOnce(teamInfo(1))
		.mockResolvedValueOnce(teamInfo(2));
	rotationApi.rotateTeam.mockRejectedValue(apiError('RO-VER'));
	rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.getTeamRotation).toHaveBeenCalledTimes(2);
	expect(rotation.lastError).toBeNull();
	expect(items.load).toHaveBeenCalled();
	freshPinia();
	rotationApi.getTeamRotation.mockResolvedValue(teamInfo(1));
	rotation = useRotationStore();
	await rotation.run();
	expect((rotation.lastError as { code?: string } | null)?.code).toBe(
		'RO-VER'
	);

	// M2: an item whose history sits on another item key cannot move: the
	// others still do, the error names it and there is no complete.
	freshPinia();
	vi.clearAllMocks();
	orgs.orgs = [org()];
	teams.list = [];
	items.vaults = [vaultInfo()];
	server = fakeVault(3, { history: 1 });
	server.broken = 'i0001';
	rotation = useRotationStore();
	await rotation.run();
	expect(
		batches()
			.flat()
			.map((e) => e.id)
	).toEqual(['i0000', 'i0002']);
	expect(rotation.lastError).toMatchObject({
		message: 'ROTATION_ITEM',
		itemId: 'i0001',
		vaultId: 'v1',
	});
	// The error belongs to the vault that failed, and to no other subject.
	expect(rotation.errorOf('vault', 'v1')).toBe(rotation.lastError);
	expect(rotation.errorOf('vault', 'v2')).toBeUndefined();
	expect(rotation.errorOf('org', 'o1')).toBeUndefined();
	expect(rotationApi.completeRotation).not.toHaveBeenCalled();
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
	// Two requests per batch: the page of pending items and the batch.
	expect(rotationApi.pendingItems).toHaveBeenCalledTimes(20);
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

test('a fresh start from a sync that still shows the last rotation releases its old key', async () => {
	const server = fakeVault(1, { history: 0 });
	startedElsewhere(server, 'u1');
	// The server already completed it: not rotating, version 2 is stale.
	rotationApi.getRotation.mockResolvedValue({
		fromVersion: 2,
		toVersion: 3,
		name: 'name:K2',
		keyStale: true,
		rotating: null,
		recipients: recipients(),
		remaining: 1,
	});
	await useRotationStore().run();
	expect(rotationApi.startRotation).toHaveBeenCalledWith(
		'v1',
		expect.objectContaining({ fromVersion: 2, toVersion: 3 })
	);
	expect(handles.size).toBe(0);
});

test('batches count the entries as sent: resealed blobs that grow still keep every batch under the 4 MiB body limit', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	items.vaults = [vaultInfo()];
	fakeVault(4, { history: 0, data: () => 'x'.repeat(1024 * 1024) });
	// A reseal that doubles the size: 1 MiB in, 2 MiB out.
	crypto.resealItemBlob.mockImplementation(
		async (_a, _b, data: string) => data + data
	);
	const running = useRotationStore().run();
	while (!rotationApi.completeRotation.mock.calls.length) {
		await flush();
		vi.runOnlyPendingTimers();
	}
	await running;
	expect(batches().map((batch) => batch.length)).toEqual([1, 1, 1, 1]);
	for (const batch of batches())
		expect(JSON.stringify({ items: batch }).length).toBeLessThan(
			4 * 1024 * 1024
		);
});

/// Vaults v1, v2, … of org o1 without items, each with its own rotation
/// state, all stale.
function emptyVaults(ids: string[]) {
	const links = new Map<string, string | undefined>();
	rotationApi.getRotation.mockImplementation(async (id: string) => ({
		fromVersion: 1,
		toVersion: 2,
		name: 'name:K1',
		keyStale: true,
		rotating: links.get(id)
			? {
					by: 'u1',
					heartbeatAt: new Date().toISOString(),
					link: links.get(id),
				}
			: null,
		recipients: recipients(),
		remaining: 0,
	}));
	rotationApi.startRotation.mockImplementation(
		async (id: string, body: { link?: string }) => {
			links.set(id, body.link ?? links.get(id));
		}
	);
	rotationApi.completeRotation.mockResolvedValue(undefined);
	api.sync.mockImplementation(async () => ({
		vaults: ids.map((id): VaultDto => ({
			id,
			name: 'name:K1',
			keyVersion: 1,
			revision: 1,
			role: 'manage',
			grant: { envelope: 'K1', keyVersion: 1 },
			travelSafe: false,
			approvalRequired: false,
			orgId: 'o1',
			via: 'member',
			teamId: null,
			exposedAt: null,
			keyStale: true,
			rotating: null,
			data: false,
		})),
		items: [],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	}));
	items.vaults = ids.map((id) => vaultInfo({ id }));
}

test('one members list per org and one reload after all vaults in a pass', async () => {
	emptyVaults(['v1', 'v2']);
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v2', 2);
	expect(orgApi.listMembers).toHaveBeenCalledTimes(1);
	expect(items.load).toHaveBeenCalledTimes(1);

	// The next pass asks again.
	await rotation.run();
	expect(orgApi.listMembers).toHaveBeenCalledTimes(2);
});

test('a 429 is no error: the pass stops and runs again after Retry-After, or after a minute without one', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	emptyVaults(['v1', 'v2']);
	rotationApi.getRotation.mockRejectedValueOnce(
		Object.assign(apiError('RL', 429), { retryAfter: 5 })
	);
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(rotation.errorOf('vault', 'v1')).toBeUndefined();
	// v2 waits too.
	expect(rotationApi.getRotation).toHaveBeenCalledTimes(1);
	// A sync meanwhile starts no pass.
	await rotation.run();
	expect(rotationApi.getRotation).toHaveBeenCalledTimes(1);
	expect(items.load).not.toHaveBeenCalled();
	vi.advanceTimersByTime(4_999);
	expect(items.load).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(items.load).toHaveBeenCalledTimes(1);
	// The reload's sync runs the pass again (as `afterSync` would).
	await rotation.run();
	expect(rotationApi.completeRotation).toHaveBeenCalledTimes(2);

	// Without Retry-After: a minute.
	freshPinia();
	vi.clearAllMocks();
	emptyVaults(['v1']);
	rotationApi.getRotation.mockRejectedValueOnce(apiError('RL', 429));
	await useRotationStore().run();
	vi.advanceTimersByTime(59_999);
	expect(items.load).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(items.load).toHaveBeenCalledTimes(1);
});

test('a team rotation re-wraps the new key of a rotating vault only when it came from the link', async () => {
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
	teams.list = [{ id: 't1', orgId: 'o1', key: teamKey({ stale: true }) }];
	teams.teamKey.mockReturnValue({
		handle: 71,
		orgId: 'o1',
		via: 'member',
		keyId: 1,
		publicKey: b64(TEAM_PK),
	});
	const teamInfo = (versions: number[]) => ({
		fromKeyId: 1,
		toKeyId: 2,
		recipients: [
			{
				granteeType: 'member',
				granteeId: 'm1',
				keyId: 1,
				publicKey: b64(MEMBER_PK),
			},
		],
		vaults: versions.map((keyVersion) => ({ id: 'v1', keyVersion })),
	});
	// v1 rotates 1 → 2 and the team has only a version 2 grant (shared
	// during the rotation). The old grant does not open here, so the version
	// 2 grant comes back unverified.
	const syncWith = (fromEnvelope: string) =>
		api.sync.mockResolvedValue({
			vaults: [
				{
					...vaultInfo({ keyVersion: 2, keyStale: false }),
					role: 'manage',
					revision: 1,
					grant: { envelope: 'K2', keyVersion: 2 },
					travelSafe: false,
					approvalRequired: false,
					via: 'member',
					teamId: null,
					exposedAt: null,
					data: false,
					rotating: {
						by: 'u2',
						heartbeatAt: new Date().toISOString(),
						fromGrant: { envelope: fromEnvelope, keyVersion: 1 },
						link: 'link:K1:K2',
					},
				} satisfies VaultDto,
			],
			items: [],
			folders: [],
			metas: [],
			orgMetas: [],
			orgs: [],
		});
	rotationApi.getTeamRotation.mockResolvedValue(teamInfo([2]));
	syncWith('bad-K1');
	let rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.rotateTeam).not.toHaveBeenCalled();
	expect((rotation.lastError as Error | null)?.message).toBe(
		'ROTATION_KEY_MISSING'
	);
	expect(handles.size).toBe(0);

	// With the old key the link opens: both versions are re-wrapped.
	freshPinia();
	rotationApi.getTeamRotation.mockResolvedValue(teamInfo([1, 2]));
	syncWith('K1');
	rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(rotationApi.rotateTeam.mock.calls[0][1]).toMatchObject({
		vaultGrants: [
			{ vaultId: 'v1', keyVersion: 1 },
			{ vaultId: 'v1', keyVersion: 2 },
		],
	});
	expect(handles.size).toBe(0);
});

/// Org o1 whose own membership key (handle 20, key id 1) is stale, with
/// every envelope wrapped to it: two vault grants, a team key grant and an
/// org key grant. The org key (id 1, ORG_PK) is current.
function staleMembership(over: object = {}) {
	const own = org({
		membership: {
			memberId: 'm1',
			key: {
				keyId: 1,
				publicKey: b64(MEMBER_PK),
				privateWrap: 'mw',
				recovery: null,
				stale: true,
			},
		},
		policy: { adminsSeeAllVaults: true, recoveryEnabled: true },
		...over,
	});
	orgs.orgs = [own];
	orgApi.membershipEnvelopes.mockResolvedValue({
		vaultGrants: [
			{ vaultId: 'v1', keyVersion: 1, envelope: 'K1' },
			{ vaultId: 'v1', keyVersion: 2, envelope: 'K2' },
		],
		teamKeyGrants: [{ teamId: 't1', keyId: 1, envelope: 'tg' }],
		orgKeyGrants: [{ keyId: 1, envelope: 'og' }],
	});
	let rotated = false;
	orgApi.rotateMembershipKey.mockImplementation(async () => {
		rotated = true;
	});
	let next = 900;
	const open = (name: string) => {
		names.set(++next, name);
		handles.add(next);
		return next;
	};
	crypto.unwrapTeamKey.mockImplementation(async () => open('T1'));
	crypto.unwrapOrgKey.mockImplementation(async () => open('O1'));
	crypto.wrapMembershipKey.mockImplementation(
		async (_k, to: Uint8Array, _u, _o, keyId: number) =>
			`mw-${to[0]}-${keyId}`
	);
	crypto.wrapMembershipRecovery.mockImplementation(
		async (_k, to: Uint8Array, _o, orgKeyId: number) =>
			`rw-${to[0]}-${orgKeyId}`
	);
	// The reload shows the key as rotated once the server took it.
	items.load.mockImplementation(async () => {
		if (rotated)
			orgs.orgs = [org({ ...own, membership: org().membership })];
	});
	return own;
}

test('departed admin: the engine rotates the own stale membership key first (no recovery wrap to the stale org key), then the org key and the team key, each wrapped only to fresh membership keys', async () => {
	const staleTeam = [
		{
			id: 't1',
			kind: 'custom',
			isMember: true,
			key: teamKey({ stale: true }),
		},
	];
	const own = staleMembership({
		orgKey: { ...org().orgKey, stale: true },
		teams: staleTeam,
	});
	teams.list = [{ id: 't1', orgId: 'o1', key: teamKey({ stale: true }) }];
	teams.teamKey.mockReturnValue({
		handle: 71,
		orgId: 'o1',
		via: 'member',
		keyId: 1,
		publicKey: b64(TEAM_PK),
	});
	rotationApi.getRekey.mockResolvedValue({
		fromKeyId: 1,
		toKeyId: 2,
		orphaned: false,
		stale: true,
		recipients: [{ memberId: 'm1', keyId: 2, publicKey: b64(MEMBER_PK) }],
		teams: [],
		vaults: [],
		serviceAccounts: [],
	});
	rotationApi.getTeamRotation.mockResolvedValue({
		fromKeyId: 1,
		toKeyId: 2,
		recipients: [
			{
				granteeType: 'member',
				granteeId: 'm1',
				keyId: 2,
				publicKey: b64(MEMBER_PK),
			},
		],
		vaults: [],
	});
	// m1 rotated (key 2); m2 is offline with a stale key, left out.
	orgApi.listMembers.mockResolvedValue([
		{
			memberId: 'm1',
			role: 'owner',
			key: { keyId: 2, publicKey: b64(MEMBER_PK), stale: false },
		},
		{
			memberId: 'm2',
			role: 'admin',
			key: { keyId: 1, publicKey: b64(OTHER_PK), stale: true },
		},
	]);
	const orgKey2 = { ...org().orgKey, keyId: 2 };
	orgs.openedOrgKey.mockImplementation(() =>
		rotationApi.rekey.mock.calls.length
			? { handle: 31, keyId: 2, publicKey: b64(ORG_PK), envelope: 'og2' }
			: { handle: 30, keyId: 1, publicKey: b64(ORG_PK), envelope: 'og' }
	);
	// Each reload shows what was rotated so far.
	items.load.mockImplementation(async () => {
		const rotated = orgApi.rotateMembershipKey.mock.calls.length > 0;
		const fresh = {
			memberId: 'm1',
			key: { ...org().membership.key, keyId: 2, stale: false },
		};
		orgs.orgs = [
			org({
				...own,
				orgKey: rotationApi.rekey.mock.calls.length
					? orgKey2
					: own.orgKey,
				membership: rotated ? fresh : own.membership,
				teams: rotationApi.rotateTeam.mock.calls.length
					? [{ ...staleTeam[0], key: teamKey() }]
					: staleTeam,
			}),
		];
	});
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	const at = (fn: { mock: { invocationCallOrder: number[] } }, n = 0) =>
		fn.mock.invocationCallOrder.at(n) ?? -1;
	const order = [
		at(orgApi.rotateMembershipKey),
		at(items.load),
		at(rotationApi.rekey),
		at(items.load, 1),
		at(rotationApi.rotateTeam),
	];
	expect(order[0]).toBeGreaterThan(0);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	// No recovery wrap to the stale org key: the auto-wrap adds it later.
	expect(orgApi.rotateMembershipKey.mock.calls[0][1]).toMatchObject({
		keyId: 2,
		recovery: null,
	});
	expect(crypto.wrapMembershipRecovery).not.toHaveBeenCalled();
	expect(rotationApi.rekey.mock.calls[0][1]).toMatchObject({
		grants: [{ memberId: 'm1' }],
	});
	expect(handles.size).toBe(0);

	// A server that lists the stale m2 as a recipient is refused.
	for (const [kind, mockOf] of [
		['org', () => rotationApi.getRekey],
		['team', () => rotationApi.getTeamRotation],
	] as const) {
		freshPinia();
		rotationApi.rekey.mockClear();
		rotationApi.rotateTeam.mockClear();
		orgApi.rotateMembershipKey.mockClear();
		items.load.mockResolvedValue(undefined);
		orgs.openedOrgKey.mockReturnValue({
			handle: 30,
			keyId: 1,
			publicKey: b64(ORG_PK),
			envelope: 'og',
		});
		teams.list =
			kind === 'team'
				? [{ id: 't1', orgId: 'o1', key: teamKey({ stale: true }) }]
				: [];
		orgs.orgs = [
			org({
				orgKey: { ...org().orgKey, stale: kind === 'org' },
				teams: kind === 'team' ? staleTeam : [],
			}),
		];
		const info = (await mockOf().getMockImplementation()!('o1')) as {
			recipients: object[];
		};
		mockOf().mockResolvedValue({
			...info,
			recipients: [
				...info.recipients,
				kind === 'org'
					? { memberId: 'm2', keyId: 1, publicKey: b64(OTHER_PK) }
					: {
							granteeType: 'member',
							granteeId: 'm2',
							keyId: 1,
							publicKey: b64(OTHER_PK),
						},
			],
		});
		const refusing = useRotationStore();
		await refusing.run();
		expect(rotationApi.rekey).not.toHaveBeenCalled();
		expect(rotationApi.rotateTeam).not.toHaveBeenCalled();
		expect((refusing.lastError as Error | null)?.message).toBe(
			'ROTATION_RECIPIENTS'
		);
	}
});

test('membership rotation sends vault grants beyond one request ahead in pages of 2000 to the same new key', async () => {
	staleMembership();
	const grants = Array.from({ length: 4500 }, (_, i) => ({
		vaultId: `v${i}`,
		keyVersion: 1,
		envelope: 'K1',
	}));
	orgApi.membershipEnvelopes.mockResolvedValue({
		vaultGrants: grants,
		teamKeyGrants: [],
		orgKeyGrants: [],
	});
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	const pages = orgApi.stageMembershipVaultGrants.mock.calls as [
		string,
		{
			keyId: number;
			publicKey: string;
			vaultGrants: { vaultId: string }[];
		},
	][];
	const [[, body]] = orgApi.rotateMembershipKey.mock.calls as [
		string,
		{ publicKey: string; vaultGrants: { vaultId: string }[] },
	][];
	expect(
		pages.map(([orgId, p]) => [orgId, p.keyId, p.vaultGrants.length])
	).toEqual([
		['o1', 2, 2000],
		['o1', 2, 2000],
	]);
	expect(pages.every(([, p]) => p.publicKey === body.publicKey)).toBe(true);
	expect(body.vaultGrants).toHaveLength(500);
	expect(
		[...pages.flatMap(([, p]) => p.vaultGrants), ...body.vaultGrants].map(
			(g) => g.vaultId
		)
	).toEqual(grants.map((g) => g.vaultId));
	expect(handles.size).toBe(0);
});

test('membership rotation re-wraps vault, team and org key envelopes and adds a recovery wrap to the current org key; K-SET reloads and retries', async () => {
	staleMembership();
	orgApi.rotateMembershipKey.mockRejectedValueOnce(apiError('K-SET'));
	const rotation = useRotationStore();
	// The reload after K-SET runs the engine again (as `afterSync` would).
	const reload = items.load.getMockImplementation()!;
	items.load.mockImplementation(async () => {
		await reload();
		void rotation.run();
	});
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(orgApi.membershipEnvelopes).toHaveBeenCalledTimes(2);
	expect(orgApi.rotateMembershipKey).toHaveBeenCalledTimes(2);
	const [orgId, body] = orgApi.rotateMembershipKey.mock.calls[1] as [
		string,
		{ publicKey: string },
	];
	expect(orgId).toBe('o1');
	const pair = fromB64(body.publicKey);
	const p = pair[0];
	expect(body).toEqual({
		keyId: 2,
		publicKey: body.publicKey,
		// The private half goes to the own verified account key only.
		privateWrap: `mw-${ACCOUNT_PK[0]}-2`,
		recovery: { orgKeyId: 1, envelope: `rw-${ORG_PK[0]}-1` },
		vaultGrants: [
			{ vaultId: 'v1', keyVersion: 1, envelope: `vw-${p}` },
			{ vaultId: 'v1', keyVersion: 2, envelope: `vw-${p}` },
		],
		teamKeyGrants: [{ teamId: 't1', keyId: 1, envelope: `tw-${p}` }],
		orgKeyGrants: [{ keyId: 1, envelope: `ow-${p}` }],
	});
	// Opened with the old membership key (handle 20), each in its domain.
	expect(crypto.unwrapVaultKey).toHaveBeenCalledWith(20, 'K1', 'v1', 1);
	expect(crypto.unwrapTeamKey).toHaveBeenCalledWith(
		20,
		'tg',
		't1',
		1,
		'member',
		'm1'
	);
	expect(crypto.unwrapOrgKey).toHaveBeenCalledWith(20, 'og', 'o1', 1, 'm1');
	expect(crypto.wrapTeamKey).toHaveBeenLastCalledWith(
		expect.any(Number),
		pair,
		't1',
		1,
		'member',
		'm1'
	);
	expect(crypto.wrapOrgKey).toHaveBeenLastCalledWith(
		expect.any(Number),
		pair,
		'o1',
		1,
		'm1'
	);
	expect(crypto.wrapMembershipRecovery).toHaveBeenLastCalledWith(
		expect.any(Number),
		ORG_PK,
		'o1',
		1,
		'm1',
		2
	);
	expect(handles.size).toBe(0);

	// Recovery off: no recovery wrap. An opened org key that is not the one
	// of the sync refuses the rotation before anything is sent.
	freshPinia();
	vi.clearAllMocks();
	staleMembership({
		policy: { adminsSeeAllVaults: true, recoveryEnabled: false },
	});
	await useRotationStore().run();
	expect(orgApi.rotateMembershipKey.mock.calls[0][1]).toMatchObject({
		recovery: null,
	});
	expect(crypto.wrapMembershipRecovery).not.toHaveBeenCalled();

	freshPinia();
	vi.clearAllMocks();
	staleMembership();
	orgs.openedOrgKey.mockReturnValue({
		handle: 30,
		keyId: 1,
		publicKey: b64(EVIL_PK),
		envelope: 'og',
	});
	const refused = useRotationStore();
	await refused.run();
	expect(orgApi.rotateMembershipKey).not.toHaveBeenCalled();
	expect((refused.errorOf('membership', 'o1') as Error).message).toBe(
		'ROTATION_RECIPIENTS'
	);
	expect(handles.size).toBe(0);
});

test('after a 429 the engine resumes without waiting for the next sync', async () => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	emptyVaults(['v1', 'v2']);
	// v1 rotates elsewhere (a reload in 10 minutes), then v2 hits the limit.
	const usual = rotationApi.getRotation.getMockImplementation()!;
	rotationApi.getRotation
		.mockImplementationOnce(async (id: string) => ({
			...((await usual(id)) as object),
			rotating: {
				by: 'u2',
				heartbeatAt: new Date().toISOString(),
				link: 'link:K1:K2',
			},
		}))
		.mockRejectedValueOnce(
			Object.assign(apiError('RL', 429), { retryAfter: 5 })
		);
	// The reload itself is limited once more.
	items.load.mockRejectedValueOnce(
		Object.assign(apiError('RL', 429), { retryAfter: 3 })
	);
	await useRotationStore().run();
	expect(rotationApi.getRotation).toHaveBeenCalledTimes(2);
	vi.advanceTimersByTime(5_000);
	expect(items.load).toHaveBeenCalledTimes(1);
	await flush();
	vi.advanceTimersByTime(3_000);
	expect(items.load).toHaveBeenCalledTimes(2);
});

test('a stale per-subject error is cleared when the subject succeeds on a re-entered run', async () => {
	emptyVaults(['v1']);
	const rotation = useRotationStore();
	const usual = rotationApi.getRotation.getMockImplementation()!;
	// A sync during the pass asks for another one; this time v1 fails.
	rotationApi.getRotation.mockImplementationOnce(async () => {
		void rotation.run();
		throw apiError('RO-SET');
	});
	rotationApi.getRotation.mockImplementation(usual);
	await rotation.run();
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(rotation.errorOf('vault', 'v1')).toBeUndefined();
	expect(rotation.lastError).toBeNull();

	// Neither does a re-entered pass that waits (RO-ORD) or is rate limited.
	for (const then of [
		apiError('RO-ORD'),
		Object.assign(apiError('RL', 429), { retryAfter: 1 }),
	]) {
		freshPinia();
		vi.clearAllMocks();
		emptyVaults(['v1']);
		const waiting = useRotationStore();
		rotationApi.getRotation
			.mockImplementationOnce(async () => {
				void waiting.run();
				throw apiError('RO-SET');
			})
			.mockRejectedValueOnce(then);
		await waiting.run();
		expect(rotationApi.getRotation).toHaveBeenCalledTimes(2);
		expect(waiting.errorOf('vault', 'v1')).toBeUndefined();
		expect(waiting.lastError).toBeNull();
	}
});

test('while an account key rotation runs in this tab, the engine starts no pass and no further step', async () => {
	emptyVaults(['v1', 'v2']);
	const rotation = useRotationStore();
	vaultState.accountRotating = true;
	await rotation.run();
	expect(rotationApi.getRotation).not.toHaveBeenCalled();

	// One starting mid-pass (not possible from this tab's Settings, which
	// waits for the engine, but the guard holds): v2 is not started.
	vaultState.accountRotating = false;
	const usual = rotationApi.getRotation.getMockImplementation()!;
	rotationApi.getRotation.mockImplementationOnce(async (id: string) => {
		vaultState.accountRotating = true;
		return usual(id) as unknown;
	});
	await rotation.run();
	// The step under way ends; the next one does not start.
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(rotationApi.getRotation.mock.calls.flat()).not.toContain('v2');
	expect(rotation.running).toBe(false);
});

test('a keyStale private vault rotates with its new key wrapped only to the own verified account key; any other recipient is refused; a new keyStale is picked up again', async () => {
	const server = fakeVault(2, { history: 0, own: true });
	items.vaults = [vaultInfo({ orgId: null })];
	const rotation = useRotationStore();
	const complete = rotationApi.completeRotation.getMockImplementation()!;
	// An account key rotation meanwhile marks the vault stale once more.
	rotationApi.completeRotation.mockImplementationOnce(
		async (...args: [string, number]) => {
			await complete(...args);
			server.keyStale = true;
			server.name = `name:K${server.keyVersion}`;
		}
	);
	items.load.mockImplementation(async () => {
		items.vaults = [
			vaultInfo({
				orgId: null,
				keyVersion: server.keyVersion,
				keyStale: server.keyStale,
			}),
		];
		void rotation.run();
	});
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(orgApi.listMembers).not.toHaveBeenCalled();
	// Opened through the account key (handle 10).
	expect(crypto.unwrapVaultKey).toHaveBeenCalledWith(10, 'K1', 'v1', 1);
	expect(rotationApi.startRotation.mock.calls[0][1]).toMatchObject({
		fromVersion: 1,
		toVersion: 2,
		grants: [
			{
				granteeType: 'user',
				granteeId: 'u1',
				keyId: 1,
				envelope: `vw-${ACCOUNT_PK[0]}`,
			},
		],
	});
	expect(rotationApi.completeRotation.mock.calls).toEqual([
		['v1', 2],
		['v1', 3],
	]);
	expect(sealedUnder().length).toBe(4);
	expect(handles.size).toBe(0);

	// A recipient this client cannot verify: nothing is started.
	for (const bad of [
		{ publicKey: b64(EVIL_PK) },
		{ granteeId: 'u2' },
		{ granteeType: 'member' },
		{ keyId: 2 },
	]) {
		freshPinia();
		vi.clearAllMocks();
		const again = fakeVault(1, { own: true });
		again.recipients = [{ ...again.recipients[0], ...bad }];
		items.vaults = [vaultInfo({ orgId: null })];
		const refused = useRotationStore();
		await refused.run();
		expect(rotationApi.startRotation).not.toHaveBeenCalled();
		expect((refused.errorOf('vault', 'v1') as Error).message).toBe(
			'ROTATION_RECIPIENTS'
		);
	}
	// Two recipients for a private vault: refused as well.
	freshPinia();
	vi.clearAllMocks();
	const two = fakeVault(1, { own: true });
	two.recipients = [...two.recipients, ...recipients().slice(0, 1)];
	items.vaults = [vaultInfo({ orgId: null })];
	await useRotationStore().run();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
});

test('data vaults rotate too, an org one only for its owners and admins (DV-ROLE for members)', async () => {
	// A member holds manage on the org data vault through the team grant.
	fakeVault(1, { history: 0 });
	orgs.orgs = [org({ role: 'member' })];
	items.dataVaults = [vaultInfo()];
	await useRotationStore().run();
	expect(rotationApi.getRotation).not.toHaveBeenCalled();
	expect(rotationApi.startRotation).not.toHaveBeenCalled();

	// An admin of the org rotates it.
	freshPinia();
	vi.clearAllMocks();
	fakeVault(1, { history: 0 });
	orgs.orgs = [org({ role: 'admin' })];
	items.dataVaults = [vaultInfo()];
	await useRotationStore().run();
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);

	// The own private data vault rotates whatever the org role.
	freshPinia();
	vi.clearAllMocks();
	fakeVault(1, { history: 0, own: true });
	orgs.orgs = [org({ role: 'member' })];
	items.dataVaults = [vaultInfo({ orgId: null })];
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
});

test('rotation reseals the metadata of every attachment under the new item key; the files stay', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(2, { history: 0 });
	server.state.get('i0000')!.attachments = ['a1', 'a2'];
	crypto.resealAttachmentMeta.mockImplementation(
		async (_a, _b, meta: string) => `re-${meta}`
	);
	await useRotationStore().run();
	const [batch] = batches();
	expect(batch[0].attachments).toEqual([
		{ id: 'a1', meta: 're-m-a1', itemKeyVersion: 2 },
		{ id: 'a2', meta: 're-m-a2', itemKeyVersion: 2 },
	]);
	expect(batch[1]).not.toHaveProperty('attachments');
	const oldItemKey = (await crypto.openItemKey.mock.results[0]
		.value) as number;
	const [, newItemKey] = crypto.sealItemKey.mock.calls[0] as unknown[];
	expect(crypto.resealAttachmentMeta).toHaveBeenCalledWith(
		oldItemKey,
		newItemKey,
		'm-a1',
		'i0000',
		'a1'
	);
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(handles.size).toBe(0);
});

test('an attachment that came after the page was read (RO-ATT): the rest of the batch goes at once, the item in the next sweep', async () => {
	items.vaults = [vaultInfo()];
	const server = fakeVault(3, { history: 0 });
	server.state.get('i0001')!.attachments = ['a1'];
	server.attachedLater = 'i0001';
	crypto.resealAttachmentMeta.mockImplementation(
		async (_a, _b, meta: string) => `re-${meta}`
	);
	const rotation = useRotationStore();
	await rotation.run();
	const sent = batches().map((b) => b.map((e) => e.id));
	expect(sent).toEqual([
		['i0000', 'i0001', 'i0002'],
		['i0000', 'i0002'],
		['i0001'],
	]);
	expect(batches()[2][0].attachments).toEqual([
		{ id: 'a1', meta: 're-m-a1', itemKeyVersion: 2 },
	]);
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
	expect(rotation.lastError).toBeNull();
	expect(handles.size).toBe(0);
});

/// One item of v1 a revoked item grant left stale (the vault itself is not):
/// the sync, its history and the server's recipients for it.
function staleItem(
	recipients: {
		granteeType: 'member' | 'team' | 'user';
		granteeId: string;
		role: 'read' | 'write';
		keyId: number;
		publicKey: string;
	}[],
	own = false
) {
	items.vaults = [vaultInfo({ keyStale: false, orgId: own ? null : 'o1' })];
	items.staleItems = new Set(['i1']);
	items.items = new Map([['i1', { vaultId: 'v1' }]]);
	rotationApi.getItemRotation.mockResolvedValue({
		revision: 3,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		keyStale: true,
		recipients,
	});
	api.sync.mockResolvedValue({
		vaults: [
			{
				id: 'v1',
				name: 'name:K1',
				keyVersion: 1,
				revision: 1,
				role: 'manage',
				grant: { envelope: 'K1', keyVersion: 1 },
				travelSafe: false,
				approvalRequired: false,
				orgId: own ? null : 'o1',
				via: own ? 'user' : 'member',
				teamId: null,
				exposedAt: null,
				keyStale: false,
				data: false,
				rotating: null,
			} satisfies VaultDto,
		],
		items: [
			{
				id: 'i1',
				vaultId: 'v1',
				itemKey: 'ik-under-K1',
				itemKeyVersion: 1,
				vaultKeyVersion: 1,
				schemaVersion: 1,
				data: 'data-i1',
				revision: 3,
				deletedAt: null,
				purgedAt: null,
				updatedAt: '2026-12-15T00:00:00Z',
				editedAt: '2026-12-15T00:00:00Z',
				keyStale: true,
				attachments: [
					{
						id: 'a1',
						size: 140,
						meta: 'm-a1',
						itemKeyVersion: 1,
						createdAt: '2026-12-15T00:00:00Z',
					},
				],
			},
		],
		folders: [],
		metas: [],
		orgMetas: [],
		orgs: [],
	});
	api.itemHistory.mockResolvedValue([
		{
			revision: 2,
			itemKeyVersion: 1,
			schemaVersion: 1,
			data: 'h-i1',
			createdAt: '2026-12-15T00:00:00Z',
		},
	]);
	crypto.resealAttachmentMeta.mockImplementation(
		async (_a, _b, meta: string) => `re-${meta}`
	);
	crypto.wrapItemGrant.mockImplementation(
		async (_k, from: number, to: Uint8Array) => `ig-${from}-${to[0]}`
	);
	rotationApi.rotateItemKey.mockResolvedValue({ revision: 4 });
}

test('a revoked item grant: only that item gets a new item key under the same vault key, with its history, attachments and the remaining grants wrapped from the own membership key', async () => {
	staleItem([
		{
			granteeType: 'member',
			granteeId: 'm2',
			role: 'read',
			keyId: 1,
			publicKey: b64(OTHER_PK),
		},
		{
			granteeType: 'team',
			granteeId: 't1',
			role: 'write',
			keyId: 1,
			publicKey: b64(TEAM_PK),
		},
	]);
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	// No vault rotation: only the item.
	expect(rotationApi.startRotation).not.toHaveBeenCalled();
	expect(rotationApi.rotateItems).not.toHaveBeenCalled();
	expect(rotationApi.rotateItemKey).toHaveBeenCalledOnce();
	const [itemId, entry] = rotationApi.rotateItemKey.mock.calls[0] as [
		string,
		RotationItem,
	];
	expect(itemId).toBe('i1');
	expect(entry).toEqual({
		id: 'i1',
		revision: 3,
		vaultKeyVersion: 1,
		itemKey: 'ik-under-K1',
		itemKeyVersion: 2,
		data: 're-data-i1',
		history: [{ revision: 2, data: 're-h-i1', itemKeyVersion: 2 }],
		attachments: [{ id: 'a1', meta: 're-m-a1', itemKeyVersion: 2 }],
		senderKeyId: 1,
		grants: [
			{
				granteeType: 'member',
				granteeId: 'm2',
				keyId: 1,
				envelope: 'ig-20-5',
			},
			{
				granteeType: 'team',
				granteeId: 't1',
				keyId: 1,
				envelope: 'ig-20-8',
			},
		],
	});
	// The new item key is the one the grants carry.
	const [, newItemKey] = crypto.sealItemKey.mock.calls[0] as unknown[];
	expect(crypto.wrapItemGrant).toHaveBeenCalledWith(
		newItemKey,
		20,
		OTHER_PK,
		'i1',
		2
	);
	expect(sealedUnder()).toEqual(['K1']);
	expect(items.load).toHaveBeenCalled();
	expect(handles.size).toBe(0);
});

test('an item of a private vault re-wraps its grants from the account key to the account keys the people list confirms; any other recipient stops it before anything is sent', async () => {
	const person = {
		granteeType: 'user' as const,
		granteeId: 'u2',
		role: 'read' as const,
		keyId: 1,
		publicKey: b64(OTHER_PK),
	};
	staleItem([person], true);
	// The private vault's grant opens with the account key (handle 10).
	crypto.unwrapVaultKey.mockImplementation(async (h: number) => {
		if (h !== 10) throw new Error('DECRYPT_FAILED');
		return 77;
	});
	names.set(77, 'K1');
	handles.add(77);
	api.people.mockResolvedValue([
		{
			userId: 'u2',
			name: 'Ann',
			email: 'ann@x',
			key: { keyId: 1, publicKey: b64(OTHER_PK) },
		},
	]);
	await useRotationStore().run();
	const entry = rotationApi.rotateItemKey.mock.calls[0][1] as RotationItem;
	expect(entry.senderKeyId).toBe(1);
	expect(entry.grants).toEqual([
		{ granteeType: 'user', granteeId: 'u2', keyId: 1, envelope: 'ig-10-5' },
	]);

	// The server names another key for u2 than the people list: refused.
	vi.mocked(rotationApi.rotateItemKey).mockClear();
	staleItem([{ ...person, publicKey: b64(EVIL_PK) }], true);
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotationApi.rotateItemKey).not.toHaveBeenCalled();
	expect((rotation.errorOf('item', 'i1') as Error).message).toBe(
		'ROTATION_RECIPIENTS'
	);
});

test('a stale item waits while its vault rotates or is stale itself, and is left to managers', async () => {
	staleItem([]);
	items.vaults = [vaultInfo({ keyStale: false, role: 'write' })];
	await useRotationStore().run();
	items.vaults = [vaultInfo({ keyStale: false, rotating: { by: 'u2' } })];
	await useRotationStore().run();
	expect(rotationApi.getItemRotation).not.toHaveBeenCalled();
	expect(rotationApi.rotateItemKey).not.toHaveBeenCalled();
});

test('a vault rotation carries the item grants of each item to its new item key', async () => {
	items.vaults = [vaultInfo()];
	fakeVault(1, { history: 0 });
	const pending = rotationApi.pendingItems.getMockImplementation() as (
		vaultId: string,
		after?: string
	) => Promise<{ items: PendingItem[] }>;
	rotationApi.pendingItems.mockImplementation(
		async (vaultId: string, after?: string) => {
			const page = await pending(vaultId, after);
			page.items[0].grants = [
				{
					granteeType: 'member',
					granteeId: 'm2',
					role: 'write',
					keyId: 1,
					publicKey: b64(OTHER_PK),
				},
			];
			return page;
		}
	);
	crypto.wrapItemGrant.mockImplementation(
		async (_k, from: number, to: Uint8Array) => `ig-${from}-${to[0]}`
	);
	await useRotationStore().run();
	const [[entry]] = batches();
	expect(entry).toMatchObject({
		itemKeyVersion: 2,
		senderKeyId: 1,
		grants: [
			{
				granteeType: 'member',
				granteeId: 'm2',
				keyId: 1,
				envelope: 'ig-20-5',
			},
		],
	});
	expect(rotationApi.completeRotation).toHaveBeenCalledWith('v1', 2);
});

test('many stale items rotate with one sync per pass and one rotation info per item', async () => {
	staleItem([
		{
			granteeType: 'member',
			granteeId: 'm2',
			role: 'read',
			keyId: 1,
			publicKey: b64(OTHER_PK),
		},
	]);
	const ids = ['i1', 'i2', 'i3'];
	items.staleItems = new Set(ids);
	items.items = new Map(ids.map((id) => [id, { vaultId: 'v1' }]));
	const data = (await api.sync()) as {
		items: { id: string; data: string }[];
	};
	const [first] = data.items;
	data.items = ids.map((id) => ({ ...first, id, data: `data-${id}` }));
	api.sync.mockClear();
	api.sync.mockResolvedValue(data);
	const rotation = useRotationStore();
	await rotation.run();
	expect(rotation.lastError).toBeNull();
	expect(api.sync).toHaveBeenCalledOnce();
	expect(rotationApi.getItemRotation).toHaveBeenCalledTimes(3);
	expect(api.itemHistory).toHaveBeenCalledTimes(3);
	expect(
		rotationApi.rotateItemKey.mock.calls.map((c: unknown[]) => c[0])
	).toEqual(ids);
	expect(handles.size).toBe(0);
});
