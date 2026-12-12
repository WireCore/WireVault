import { beforeEach, expect, test, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { TemplateDefJs } from '@wirevault/core-wasm';

const PUBLIC_KEY = new Uint8Array(32).fill(7);
const MEMBER_PK = new Uint8Array(32).fill(3);
const TEAM_PK = new Uint8Array(32).fill(8);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

const crypto = vi.hoisted(() => ({
	deriveUserDataKey: vi.fn(),
	newSymmetricKey: vi.fn(),
	sealVaultName: vi.fn(),
	wrapVaultKey: vi.fn(),
	unwrapVaultKey: vi.fn(),
	openVaultName: vi.fn(),
	openItemKey: vi.fn(),
	openItem: vi.fn(),
	openDataRecord: vi.fn(),
	sealDataRecord: vi.fn(),
	dataRecordToJson: vi.fn(),
	sealItemKey: vi.fn(),
	openUserData: vi.fn(),
	sealUserData: vi.fn(),
	openItemOrgMeta: vi.fn(),
	sealItemOrgMeta: vi.fn(),
	releaseKey: vi.fn(),
	publicKeyOf: vi.fn(),
}));
const api = vi.hoisted(() => ({
	sync: vi.fn(),
	createVault: vi.fn(),
	createItem: vi.fn(),
	updateItem: vi.fn(),
	trashItem: vi.fn(),
	createGrant: vi.fn(),
	putMeta: vi.fn(),
	putOrgMeta: vi.fn(),
}));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...api,
}));
vi.mock('../lib/orgApi', () => ({}));
vi.mock('../lib/rotationApi', () => ({}));
vi.mock('../lib/authClient', () => ({ authClient: {} }));
const keys = vi.hoisted(() => ({ sealed: [] as object[] }));
vi.mock('./vault', () => ({
	useVaultStore: () => ({
		unlockedKeys: () => ({
			handle: 1,
			publicKey: PUBLIC_KEY,
			keyId: 1,
			dataKeyWrap: null,
		}),
		withProof: <T>(action: () => Promise<T>) => action(),
		get sealed() {
			return keys.sealed;
		},
	}),
}));
// The org chain as plain fakes: the own membership key of o1 is handle 20.
const orgs = vi.hoisted(() => ({
	orgs: [] as { id: string; role: string }[],
	openChain: vi.fn(),
	afterSync: vi.fn(),
	membershipHandle: vi.fn(),
	orgKeyHandle: vi.fn(),
}));
vi.mock('./orgs', () => ({ useOrgsStore: () => orgs }));
// The teams of o1: the all-members team's key is open here unless a test
// changes it.
type FakeTeam = {
	id: string;
	kind: string;
	status: string;
	key: { keyId: number; publicKey: string; stale: boolean } | null;
};
const teams = vi.hoisted(() => ({ list: [] as FakeTeam[] }));
vi.mock('./teams', () => ({
	useTeamsStore: () => ({ teams: () => teams.list }),
}));

import { useDataStore } from './data';
import { useHealthStore } from './health';
import { useItemsStore } from './items';
import { useSessionStore } from './session';
import { canWrite, targetVault } from '../model';

const apiError = (code: string, status: number, body: unknown = null) =>
	Object.assign(new Error(code), { code, status, body });
const vaultDto = (over: object = {}) => ({
	id: 'v1',
	name: 'sealed-name',
	keyVersion: 1,
	revision: 1,
	role: 'manage',
	grant: { envelope: 'grant', keyVersion: 1 },
	travelSafe: false,
	approvalRequired: false,
	orgId: null,
	via: 'user',
	teamId: null,
	keyStale: false,
	exposedAt: null,
	rotating: null,
	data: false,
	...over,
});
const itemDto = (id: string, vaultId: string, over: object = {}) => ({
	id,
	vaultId,
	itemKey: `ik-${id}`,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: `data-${id}`,
	revision: 1,
	deletedAt: null,
	purgedAt: null,
	updatedAt: '2026-01-01T00:00:00Z',
	editedAt: '2026-01-01T00:00:00Z',
	...over,
});
const template = (over: Partial<TemplateDefJs> = {}): TemplateDefJs => ({
	kind: 'template',
	name: 'Router',
	icon: 'server',
	version: 3,
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				{
					id: 'f1',
					type: 'text',
					label: 'Host',
					role: null,
					required: true,
					default: null,
					options: null,
				},
			],
		},
	],
	...over,
});
// What the fake server holds; `sync` answers from it.
let server: {
	vaults: ReturnType<typeof vaultDto>[];
	items: ReturnType<typeof itemDto>[];
	records: Map<string, unknown>;
	metas: { itemId: string; data: string; revision: number }[];
	orgMetas: {
		itemId: string;
		data: string;
		itemKeyVersion: number;
		revision: number;
	}[];
};
const user = { kind: 'user' } as const;
const org = { kind: 'org', orgId: 'o1' } as const;

beforeEach(() => {
	vi.resetAllMocks();
	keys.sealed = [];
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	server = {
		vaults: [vaultDto()],
		items: [],
		records: new Map(),
		metas: [],
		orgMetas: [],
	};
	let handle = 100;
	api.sync.mockImplementation(async () => ({
		vaults: server.vaults.map((v) => ({ ...v })),
		items: server.items.map((i) => ({ ...i })),
		folders: [],
		metas: server.metas,
		orgMetas: server.orgMetas,
		orgs: [],
	}));
	crypto.deriveUserDataKey.mockResolvedValue(50);
	crypto.newSymmetricKey.mockImplementation(async () => ++handle);
	crypto.unwrapVaultKey.mockResolvedValue(60);
	crypto.openVaultName.mockResolvedValue('Name');
	crypto.openItemKey.mockImplementation(async () => ++handle);
	crypto.openItem.mockImplementation(async (_k, data: string) => ({
		type: 'login',
		templateVersion: 1,
		title: data,
		sections: [],
	}));
	crypto.openDataRecord.mockImplementation(async (_k, _data, id: string) => {
		const record = server.records.get(id);
		if (!record) throw new Error('ITEM_INVALID');
		return record;
	});
	crypto.sealDataRecord.mockResolvedValue('wv1.xc20p.r.r');
	crypto.dataRecordToJson.mockResolvedValue('{}');
	crypto.sealItemKey.mockResolvedValue('wv1.xc20p.k.k');
	crypto.sealVaultName.mockResolvedValue('wv1.xc20p.n.n');
	crypto.wrapVaultKey.mockImplementation(
		async (_k, to: Uint8Array) => `wrapped-to-${to[0]}`
	);
	crypto.publicKeyOf.mockResolvedValue(MEMBER_PK);
	crypto.releaseKey.mockResolvedValue(undefined);
	orgs.orgs = [{ id: 'o1', role: 'admin' }];
	orgs.openChain.mockResolvedValue(undefined);
	orgs.afterSync.mockResolvedValue(undefined);
	orgs.membershipHandle.mockReturnValue(20);
	api.createVault.mockImplementation(
		async (body: { id: string; orgId?: string; data?: boolean }) => {
			const dto = vaultDto({
				id: body.id,
				data: !!body.data,
				orgId: body.orgId ?? null,
				via: body.orgId ? 'member' : 'user',
			});
			server.vaults.push(dto);
			return dto;
		}
	);
	api.createGrant.mockResolvedValue({});
	const key = { keyId: 2, publicKey: b64(TEAM_PK), stale: false };
	teams.list = [
		{ id: 'tall', kind: 'all', status: 'ready', key },
		{ id: 't2', kind: 'custom', status: 'ready', key },
	];
});

test('ensureDataVault creates once, an org one together with its all-members grant', async () => {
	const data = useDataStore();
	await useItemsStore().load();

	const id = await data.ensureDataVault(org);
	expect(api.createVault).toHaveBeenCalledOnce();
	const body = api.createVault.mock.calls[0][0] as Record<string, unknown>;
	expect(body).toMatchObject({ id, orgId: 'o1', data: true });
	// Never an org key grant: only the own membership key and the team key.
	expect(body.orgGrant).toBeUndefined();
	expect(body.grant).toEqual({ envelope: `wrapped-to-${MEMBER_PK[0]}` });
	expect(body.teamGrant).toEqual({
		teamId: 'tall',
		keyId: 2,
		envelope: `wrapped-to-${TEAM_PK[0]}`,
	});
	expect(api.createGrant).not.toHaveBeenCalled();

	// Known now: no second vault.
	expect(await data.ensureDataVault(org)).toBe(id);
	expect(api.createVault).toHaveBeenCalledOnce();

	// The private one: no org, no team grant.
	const own = await data.ensureDataVault(user);
	expect(own).not.toBe(id);
	expect(api.createVault.mock.calls[1][0]).toMatchObject({
		id: own,
		data: true,
		grant: { envelope: `wrapped-to-${PUBLIC_KEY[0]}` },
	});
	expect(api.createVault.mock.calls[1][0]).not.toHaveProperty('orgId');
	expect(api.createVault.mock.calls[1][0]).not.toHaveProperty('teamGrant');

	// Another tab was first (DV-EX): the reload finds its vault.
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	server.vaults = [vaultDto()];
	api.createVault.mockImplementationOnce(async () => {
		server.vaults.push(
			vaultDto({ id: 'd-other', data: true, orgId: 'o1', via: 'member' })
		);
		throw apiError('DV-EX', 409);
	});
	await useItemsStore().load();
	expect(await useDataStore().ensureDataVault(org)).toBe('d-other');
	expect(api.createGrant).not.toHaveBeenCalled();
});

test('no org data vault without a ready, current all-members team key', async () => {
	const all = teams.list[0];
	const key = all.key!;
	for (const change of [
		() => (all.status = 'waiting-team-key'),
		() => (all.key = null),
		() => (all.key = { ...key, stale: true }),
		() => (teams.list = teams.list.slice(1)),
	]) {
		setActivePinia(createPinia());
		useSessionStore().user = { id: 'u1', email: 'a@b.c' };
		teams.list = [all, ...teams.list.slice(1)];
		all.status = 'ready';
		all.key = key;
		change();
		await useItemsStore().load();
		await expect(
			useDataStore().saveTemplate(org, null, template())
		).rejects.toThrow('TEAM_KEY_NOT_READY');
	}
	expect(api.createVault).not.toHaveBeenCalled();
	expect(api.createItem).not.toHaveBeenCalled();
	expect(crypto.sealDataRecord).not.toHaveBeenCalled();
	expect(crypto.wrapVaultKey).not.toHaveBeenCalled();
});

test('data vaults are hidden from vault list, search, health and move targets', async () => {
	server.vaults = [
		vaultDto(),
		vaultDto({
			id: 'd1',
			data: true,
			exposedAt: '2026-06-01T00:00:00Z',
			keyStale: true,
		}),
		vaultDto({ id: 'd2', data: true, orgId: 'o1', via: 'member' }),
	];
	server.items = [itemDto('i1', 'v1'), itemDto('t1', 'd1')];
	server.records.set('t1', template());
	// A record that does not open is no unreadable item either.
	server.items.push(itemDto('t2', 'd2'));
	const items = useItemsStore();
	await items.load();
	expect(items.vaults.map((v) => v.id)).toEqual(['v1']);
	expect([...items.items.keys()]).toEqual(['i1']);
	expect(items.unreadable.size).toBe(0);
	expect(items.dataVaults.map((v) => v.id).sort()).toEqual(['d1', 'd2']);
	expect([...items.records.keys()]).toEqual(['t1']);
	expect(crypto.openItem).toHaveBeenCalledOnce();
	// Move and import targets, write checks and "change after exit".
	expect(targetVault(items.vaults, 'd1')).toBe('v1');
	expect(canWrite(items.vaults, 'd1')).toBe(false);
	expect(useHealthStore().exposed()).toEqual([]);
	expect(
		useDataStore()
			.templates(user)
			.map((t) => t.id)
	).toEqual(['t1']);

	// A data vault is no private vault: one is still made.
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	server.vaults = [vaultDto({ id: 'd1', data: true })];
	server.items = [];
	await useItemsStore().load();
	expect(api.createVault).toHaveBeenCalledOnce();
	expect(api.createVault.mock.calls[0][0]).not.toHaveProperty('data');
	expect(useItemsStore().vaults).toHaveLength(1);

	// Only a sealed key opens the private data vault: it is locked, marked
	// as data, so giving up the key deletes it too.
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	keys.sealed = [{ keyId: 1 }];
	server.vaults = [vaultDto(), vaultDto({ id: 'd1', data: true })];
	server.items = [itemDto('t1', 'd1')];
	crypto.unwrapVaultKey.mockImplementation(async (_h, _e, id: string) => {
		if (id === 'd1') throw new Error('DECRYPT_FAILED');
		return 60;
	});
	const locked = useItemsStore();
	await locked.load();
	expect(locked.locked).toEqual([
		{ id: 'd1', revision: 1, items: 1, data: true },
	]);
	expect(locked.dataVaults).toEqual([]);
	expect(locked.unreadable.size).toBe(0);
});

test('saving a template bumps version and sends If-Match', async () => {
	server.vaults = [vaultDto(), vaultDto({ id: 'd1', data: true })];
	server.items = [itemDto('t1', 'd1', { revision: 5 })];
	server.records.set('t1', template());
	const data = useDataStore();
	await useItemsStore().load();
	api.updateItem.mockResolvedValue({ revision: 6 });

	await data.saveTemplate(user, 't1', template({ name: 'Router 2' }));
	expect(crypto.dataRecordToJson).toHaveBeenCalledWith(
		template({ name: 'Router 2', version: 4 })
	);
	expect(crypto.sealDataRecord).toHaveBeenCalledWith(
		expect.any(Number),
		't1',
		1,
		template({ name: 'Router 2', version: 4 })
	);
	expect(api.updateItem).toHaveBeenCalledExactlyOnceWith('t1', 5, {
		data: 'wv1.xc20p.r.r',
		schemaVersion: 1,
	});
	expect(data.templates(user)).toEqual([
		{
			id: 't1',
			revision: 6,
			def: template({ name: 'Router 2', version: 4 }),
		},
	]);

	// A new one starts at version 1, whatever the draft says.
	api.createItem.mockResolvedValue({ revision: 1 });
	const id = await data.saveTemplate(user, null, template({ version: 9 }));
	expect(api.createItem).toHaveBeenCalledWith(
		'd1',
		expect.objectContaining({ id, data: 'wv1.xc20p.r.r' })
	);
	expect(crypto.sealDataRecord).toHaveBeenLastCalledWith(
		expect.any(Number),
		id,
		1,
		template({ version: 1 })
	);

	// An invalid draft: nothing is created, sealed or sent.
	api.createVault.mockClear();
	crypto.sealDataRecord.mockClear();
	crypto.dataRecordToJson.mockRejectedValueOnce(new Error('ITEM_INVALID'));
	await expect(
		data.saveTemplate(org, null, template({ name: '' }))
	).rejects.toThrow('ITEM_INVALID');
	expect(api.createVault).not.toHaveBeenCalled();
	expect(crypto.sealDataRecord).not.toHaveBeenCalled();

	// Deleting moves the record to the trash of the data vault.
	api.trashItem.mockResolvedValue({ revision: 7 });
	await data.deleteTemplate(user, 't1');
	expect(api.trashItem).toHaveBeenCalledWith('t1', 6);
	expect(data.templates(user).map((t) => t.id)).toEqual([id]);
});

test('a 409 reloads and reports CONFLICT', async () => {
	server.vaults = [
		vaultDto(),
		vaultDto({ id: 'd1', data: true, orgId: 'o1', via: 'member' }),
	];
	server.items = [itemDto('t1', 'd1', { revision: 5 })];
	server.records.set('t1', template());
	const data = useDataStore();
	await useItemsStore().load();
	// Another admin saved version 4 meanwhile.
	api.updateItem.mockImplementationOnce(async () => {
		server.items = [itemDto('t1', 'd1', { revision: 6 })];
		server.records.set('t1', template({ name: 'Theirs', version: 4 }));
		throw apiError('S-CF', 409, { current: server.items[0] });
	});
	await expect(
		data.saveTemplate(org, 't1', template({ name: 'Mine' }))
	).rejects.toThrow('CONFLICT');
	expect(api.sync).toHaveBeenCalledTimes(2);
	expect(data.templates(org)[0]).toMatchObject({
		revision: 6,
		def: { name: 'Theirs', version: 4 },
	});

	// The editor's draft still starts from version 3: refused without a write.
	await expect(
		data.saveTemplate(org, 't1', template({ name: 'Mine' }))
	).rejects.toThrow('CONFLICT');
	expect(api.updateItem).toHaveBeenCalledOnce();

	// From the reloaded version: exactly one more.
	api.updateItem.mockResolvedValueOnce({ revision: 7 });
	await data.saveTemplate(org, 't1', template({ name: 'Mine', version: 4 }));
	expect(api.updateItem).toHaveBeenLastCalledWith('t1', 6, {
		data: 'wv1.xc20p.r.r',
		schemaVersion: 1,
	});
	expect(data.templates(org)[0].def).toMatchObject({
		name: 'Mine',
		version: 5,
	});
});

test('templateFor finds own templates and those of the vault org only', async () => {
	server.vaults = [
		vaultDto(),
		vaultDto({ id: 'v2', orgId: 'o1', via: 'member' }),
		vaultDto({ id: 'v3', orgId: 'o2', via: 'member' }),
		vaultDto({ id: 'd1', data: true }),
		vaultDto({ id: 'd2', data: true, orgId: 'o1', via: 'member' }),
	];
	server.items = [itemDto('own', 'd1'), itemDto('shared', 'd2')];
	server.records.set('own', template({ name: 'Own' }));
	server.records.set('shared', template({ name: 'Shared' }));
	const data = useDataStore();
	await useItemsStore().load();
	expect(data.templateFor('t:own', 'v1')?.name).toBe('Own');
	expect(data.templateFor('t:own', 'v3')?.name).toBe('Own');
	expect(data.templateFor('t:shared', 'v2')?.name).toBe('Shared');
	expect(data.templateFor('t:shared', 'v1')).toBeNull();
	expect(data.templateFor('t:shared', 'v3')).toBeNull();
	expect(data.templateFor('login', 'v1')).toBeNull();
	expect(data.templateFor('t:gone', 'v1')).toBeNull();
});

test('deleted collection ids are ignored and dropped on next write', async () => {
	server.vaults = [
		vaultDto(),
		vaultDto({ id: 'v2', orgId: 'o1', via: 'member', role: 'write' }),
		vaultDto({ id: 'd1', data: true }),
		vaultDto({ id: 'd2', data: true, orgId: 'o1', via: 'member' }),
	];
	const trashed = { deletedAt: '2026-01-02T00:00:00Z' };
	server.items = [
		itemDto('i1', 'v1'),
		itemDto('i2', 'v2'),
		itemDto('c1', 'd1'),
		itemDto('c2', 'd1'),
		itemDto('cx', 'd1', trashed),
		itemDto('oc1', 'd2'),
		itemDto('ox', 'd2', trashed),
	];
	for (const id of ['c1', 'c2', 'cx', 'oc1', 'ox'])
		server.records.set(id, { kind: 'collection', name: id });
	server.metas = [{ itemId: 'i1', data: 'm-i1', revision: 2 }];
	server.orgMetas = [
		{ itemId: 'i2', data: 'om-i2', itemKeyVersion: 1, revision: 4 },
	];
	// `cnew`: made elsewhere after this load; unknown here, so it stays.
	crypto.openUserData.mockResolvedValue({
		collections: ['c1', 'cx', 'cnew'],
	});
	crypto.openItemOrgMeta.mockImplementation(async (_k, data: string) => ({
		collections: data === 'om-i2' ? ['oc1', 'ox'] : ['ox', 'oc9', 'c1'],
	}));
	crypto.sealUserData.mockResolvedValue('wv1.xc20p.m.m');
	crypto.sealItemOrgMeta.mockResolvedValue('wv1.xc20p.o.o');
	api.putMeta.mockResolvedValue({ revision: 3 });
	api.putOrgMeta.mockResolvedValue({ revision: 5 });
	const items = useItemsStore();
	const data = useDataStore();
	await items.load();
	// Kept as stored; a trashed collection is no collection any more.
	expect(items.metas.get('i1')?.collections).toEqual(['c1', 'cx', 'cnew']);
	expect(items.orgMetas.get('i2')?.collections).toEqual(['oc1', 'ox']);
	expect(data.collections(user).map((c) => c.id)).toEqual(['c1', 'c2']);
	expect(data.collections(org).map((c) => c.id)).toEqual(['oc1']);
	// The org meta opens with the item's own key and version.
	const [itemKey, envelope, itemId, version] = crypto.openItemOrgMeta.mock
		.calls[0] as unknown[];
	expect([envelope, itemId, version]).toEqual(['om-i2', 'i2', 1]);

	// Any write of the own meta drops the ids of trashed collections only.
	await items.setMeta('i1', { favorite: true });
	expect(crypto.sealUserData.mock.lastCall?.[4]).toMatchObject({
		favorite: true,
		collections: ['c1', 'cnew'],
	});
	expect(api.putMeta).toHaveBeenLastCalledWith('i1', 'wv1.xc20p.m.m', 2);
	await items.setCollection('i1', 'c2', true);
	expect(crypto.sealUserData.mock.lastCall?.[4]).toMatchObject({
		collections: ['c1', 'cnew', 'c2'],
	});
	expect(api.putMeta).toHaveBeenLastCalledWith('i1', 'wv1.xc20p.m.m', 3);

	// The org meta: sealed under the item key, If-Match the stored revision.
	await items.setCollection('i2', 'oc1', false);
	expect(crypto.sealItemOrgMeta).toHaveBeenLastCalledWith(itemKey, 'i2', 1, {
		collections: [],
	});
	expect(api.putOrgMeta).toHaveBeenLastCalledWith(
		'i2',
		{ data: 'wv1.xc20p.o.o', itemKeyVersion: 1 },
		4
	);
	// Changed elsewhere meanwhile: the change goes on top of the stored one.
	// An id not loaded here yet (`oc9`) stays; a trashed one and one of
	// another scope (the personal `c1`) go.
	api.putOrgMeta.mockRejectedValueOnce(
		apiError('S-CF', 409, {
			current: {
				itemId: 'i2',
				data: 'om-new',
				itemKeyVersion: 1,
				revision: 7,
			},
		})
	);
	api.putOrgMeta.mockResolvedValueOnce({ revision: 8 });
	await items.setCollection('i2', 'oc1', true);
	expect(crypto.sealItemOrgMeta).toHaveBeenLastCalledWith(itemKey, 'i2', 1, {
		collections: ['oc9', 'oc1'],
	});
	expect(api.putOrgMeta).toHaveBeenLastCalledWith(
		'i2',
		{ data: 'wv1.xc20p.o.o', itemKeyVersion: 1 },
		7
	);
	expect(items.orgMetas.get('i2')?.collections).toEqual(['oc9', 'oc1']);
	// An org collection only for an item of that org's vaults.
	await expect(items.setCollection('i1', 'oc1', true)).rejects.toThrow(
		'IOM-ORG'
	);

	// The item key moved on elsewhere (RO-VER): one reload, one retry on
	// the reloaded state.
	const syncs = api.sync.mock.calls.length;
	api.putOrgMeta.mockRejectedValueOnce(apiError('RO-VER', 409));
	api.putOrgMeta.mockResolvedValueOnce({ revision: 5 });
	await items.setCollection('i2', 'oc1', false);
	expect(api.sync).toHaveBeenCalledTimes(syncs + 1);
	expect(api.putOrgMeta).toHaveBeenLastCalledWith(
		'i2',
		{ data: 'wv1.xc20p.o.o', itemKeyVersion: 1 },
		4
	);
	expect(items.orgMetas.get('i2')?.collections).toEqual([]);
});

test('canEdit: the own data vault and an org one for owners and admins, never while WireCloud suspended it', async () => {
	const data = useDataStore();
	const items = useItemsStore();
	type FakeOrg = (typeof orgs.orgs)[number];
	expect(data.canEdit(user)).toBe(true);
	expect(data.canEdit(org)).toBe(true);
	orgs.orgs = [{ id: 'o1', role: 'member' }];
	expect(data.canEdit(org)).toBe(false);
	orgs.orgs = [
		{ id: 'o1', role: 'owner', wirecloud: { suspended: true } } as FakeOrg,
	];
	expect(data.canEdit(org)).toBe(false);
	items.wirecloud = {
		privateSuspended: true,
		privateLimits: {},
		refusedOrgs: [],
	};
	expect(data.canEdit(user)).toBe(false);
});

test('a lock forgets the templates and collections with the items store', async () => {
	server.vaults = [vaultDto(), vaultDto({ id: 'd1', data: true })];
	server.items = [itemDto('t1', 'd1')];
	server.records.set('t1', template());
	const data = useDataStore();
	await useItemsStore().load();
	expect(data.templates(user)).toHaveLength(1);
	// What `vault.lock()` and the sign-out call.
	useItemsStore().clear();
	expect(data.templates(user)).toEqual([]);
	expect(data.collections(user)).toEqual([]);
	expect(data.templateFor('t:t1', 'v1')).toBeNull();
});
