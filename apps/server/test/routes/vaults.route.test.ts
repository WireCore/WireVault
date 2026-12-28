import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock, { grantAs, proofAs } from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs } from '../helpers/auth';

const uuid = (n: number) =>
	`0193a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const V = uuid(1);
const I = uuid(2);
const F = uuid(3);
const sym = 'wv1.xc20p.AAAA.BBBB';
const wrapEnv = 'wv1.x25519-xc20p.AAAA.BBBB.CCCC';
const ifMatch = { 'if-match': '"1"' };
const itemBody = {
	itemKey: sym,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: sym,
};

const vault = {
	id: V,
	name: sym,
	icon: null,
	folders: null,
	foldersRevision: 0,
	keyVersion: 1,
	travelSafe: false,
	approvalRequired: false,
	revision: 3,
	ownerOrgId: null,
	keyStale: false,
	exposedAt: null,
	rotatingTo: null,
	rotationBy: null,
	rotationHeartbeatAt: null,
};
const item = {
	id: I,
	vaultId: V,
	itemKey: sym,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: sym,
	revision: 4,
	deletedAt: null,
	purgedAt: null,
	updatedAt: new Date(0),
	createdAt: new Date(0),
};

type Route = [
	string,
	'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
	string,
	unknown?,
];
const routes: Route[] = [
	['sync', 'GET', '/api/v1/sync'],
	[
		'vault create',
		'POST',
		'/api/v1/vaults',
		{ id: V, name: sym, keyVersion: 1, grant: { envelope: wrapEnv } },
	],
	['vault rename', 'PATCH', `/api/v1/vaults/${V}`, { name: sym }],
	['vault picture removed', 'PATCH', `/api/v1/vaults/${V}`, { icon: null }],
	[
		'vault folders',
		'PUT',
		`/api/v1/vaults/${V}/folders`,
		{ data: sym, keyVersion: 1 },
	],
	['vault delete', 'DELETE', `/api/v1/vaults/${V}`],
	[
		'item create',
		'POST',
		`/api/v1/vaults/${V}/items`,
		{ id: I, ...itemBody },
	],
	[
		'item update',
		'PUT',
		`/api/v1/items/${I}`,
		{ data: sym, schemaVersion: 1 },
	],
	['item trash', 'POST', `/api/v1/items/${I}/trash`],
	['item restore', 'POST', `/api/v1/items/${I}/restore`],
	['item purge', 'DELETE', `/api/v1/items/${I}`],
	['item history', 'GET', `/api/v1/items/${I}/history`],
	['item meta', 'PUT', `/api/v1/items/${I}/meta`, { data: sym }],
	['folder delete', 'DELETE', `/api/v1/folders/${F}`],
];

beforeEach(() => {
	vi.resetAllMocks();
	loginAs('user-1');
	proofAs(1);
	prismaMock.$transaction.mockImplementation(async (a: unknown) =>
		typeof a === 'function'
			? (a as (t: unknown) => unknown)(prismaMock)
			: Promise.all(a as Promise<unknown>[])
	);
});

test.each(routes)(
	'%s without proof → 403 K-PR',
	async (_name, method, url, payload) => {
		proofAs(null);
		const response = await call(method, url, {
			payload,
			headers: ifMatch,
		});
		expect(response.statusCode).toBe(403);
		expect(response.json().code).toBe('K-PR');
	}
);

test.each(routes.slice(2))(
	'user B gets 404 on %s of user A’s data',
	async (_name, method, url, payload) => {
		loginAs('user-b');
		grantAs(null);
		prismaMock.item.findUnique.mockResolvedValue(item);
		prismaMock.folder.findFirst.mockResolvedValue(null);
		prismaMock.vault.findUnique.mockResolvedValue(null);
		const response = await call(method, url, { payload, headers: ifMatch });
		expect(response.statusCode).toBe(404);
	}
);

test('PUT item without If-Match → 428 S-PR; stale → 409 S-CF with the sync shape', async () => {
	grantAs({ role: 'write' });
	prismaMock.item.findUnique.mockResolvedValue(item);
	const payload = { data: sym, schemaVersion: 1 };
	const missing = await call('PUT', `/api/v1/items/${I}`, { payload });
	expect(missing.statusCode).toBe(428);
	expect(missing.json().code).toBe('S-PR');

	const stale = await call('PUT', `/api/v1/items/${I}`, {
		payload,
		headers: { 'if-match': '"3"' },
	});
	expect(stale.statusCode).toBe(409);
	const body = stale.json<{ code: string; current: object }>();
	expect(body.code).toBe('S-CF');
	expect(Object.keys(body.current).sort()).toEqual(
		[
			'id',
			'vaultId',
			'itemKey',
			'itemKeyVersion',
			'vaultKeyVersion',
			'schemaVersion',
			'data',
			'revision',
			'deletedAt',
			'purgedAt',
			'updatedAt',
		].sort()
	);
});

test('vault rename conflict returns a VaultDto', async () => {
	grantAs({
		role: 'manage',
		keyVersion: 1,
		envelope: wrapEnv,
	});
	prismaMock.vault.updateMany.mockResolvedValue({ count: 0 });
	prismaMock.vault.findUnique.mockResolvedValue(vault);
	const response = await call('PATCH', `/api/v1/vaults/${V}`, {
		payload: { name: sym },
		headers: ifMatch,
	});
	expect(response.statusCode).toBe(409);
	expect(response.json().current).toEqual({
		id: V,
		name: sym,
		icon: null,
		folders: null,
		foldersRevision: 0,
		keyVersion: 1,
		revision: 3,
		role: 'manage',
		grant: { envelope: wrapEnv, keyVersion: 1 },
		travelSafe: false,
		approvalRequired: false,
		orgId: null,
		via: 'user',
		teamId: null,
		emergency: null,
		keyStale: false,
		exposedAt: null,
		data: false,
		rotating: null,
	});
});

test('mutations answer with ETag and revision', async () => {
	grantAs({ role: 'write' });
	prismaMock.item.findUnique.mockResolvedValue({ ...item, revision: 1 });
	prismaMock.item.updateMany.mockResolvedValue({ count: 1 });
	const response = await call('POST', `/api/v1/items/${I}/trash`, {
		headers: ifMatch,
	});
	expect(response.statusCode).toBe(200);
	expect(response.headers.etag).toBe('"2"');
	expect(response.json()).toEqual({ revision: 2 });
});

test('ids must be UUIDv7, envelopes must match, item data is capped', async () => {
	const post = (payload: unknown) =>
		call('POST', `/api/v1/vaults/${V}/items`, { payload });
	const bad = [
		{ id: 'not-a-uuid', ...itemBody },
		{ id: I.replace('-7000-', '-4000-'), ...itemBody },
		{ id: I, ...itemBody, itemKey: 'plain' },
		{ id: I, ...itemBody, data: 'wv1.xc20p.a.b.c' },
		{ id: I, ...itemBody, data: `wv1.xc20p.${'A'.repeat(270_000)}.B` },
	];
	for (const payload of bad) {
		const response = await post(payload);
		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('V-IP');
	}
	const badGrant = await call('POST', '/api/v1/vaults', {
		payload: { id: V, name: sym, keyVersion: 1, grant: { envelope: sym } },
	});
	expect(badGrant.statusCode).toBe(400);
	const badUrl = await call('DELETE', '/api/v1/items/xyz', {
		headers: ifMatch,
	});
	expect(badUrl.statusCode).toBe(400);
});

test('data of exactly 270000 characters passes the schema', async () => {
	grantAs(null);
	const data = `wv1.xc20p.${'A'.repeat(270_000 - 12)}.B`;
	expect(data).toHaveLength(270_000);
	const response = await call('POST', `/api/v1/vaults/${V}/items`, {
		payload: { id: I, ...itemBody, data },
	});
	expect(response.statusCode).toBe(404);
});

test('a folder tree of up to 384 KiB passes the folders and the rotation route, a longer one does not', async () => {
	grantAs(null);
	const tree = (length: number) => `wv1.xc20p.${'A'.repeat(length - 12)}.B`;
	const put = (length: number) =>
		call('PUT', `/api/v1/vaults/${V}/folders`, {
			payload: { data: tree(length), keyVersion: 1 },
			headers: { 'if-match': '"0"' },
		});
	expect((await put(393_216)).statusCode).toBe(404);
	const longer = await put(393_217);
	expect(longer.statusCode).toBe(400);
	expect(longer.json().code).toBe('V-IP');

	// With as many recipients as a rotation may have.
	const start = (folders: unknown) =>
		call('POST', `/api/v1/vaults/${V}/rotation`, {
			payload: {
				fromVersion: 1,
				toVersion: 2,
				name: sym,
				link: sym,
				folders,
				grants: Array.from({ length: 1000 }, () => ({
					granteeType: 'member',
					granteeId: 'm'.repeat(64),
					role: 'manage',
					keyId: 1,
					envelope: `wv1.x25519-xc20p.A.B.${'C'.repeat(491)}`,
				})),
			},
		});
	expect((await start({ data: tree(393_216), revision: 1 })).statusCode).toBe(
		404
	);
	for (const folders of [
		{ data: tree(393_217), revision: 1 },
		{ data: sym, dropped: true, revision: 1 },
		{ revision: 1 },
		{ data: sym },
		{ data: sym, revision: 0 },
	]) {
		expect((await start(folders)).statusCode).toBe(400);
	}
});

test('the routes that created and changed a personal folder are gone', async () => {
	for (const [method, url] of [
		['POST', '/api/v1/folders'],
		['PUT', `/api/v1/folders/${F}`],
	] as const) {
		const response = await call(method, url, {
			payload: { id: F, name: sym },
			headers: ifMatch,
		});
		expect(response.statusCode).toBe(404);
		expect(response.json().code).toBe('NF');
	}
});

test('sync returns tombstones without data and only the user’s own folders and metas', async () => {
	grantAs({ role: 'manage', envelope: wrapEnv, vault });
	prismaMock.vault.findMany.mockResolvedValue([{ id: V, folders: sym }]);
	prismaMock.item.findMany.mockResolvedValue([
		{
			...item,
			data: null,
			itemKey: null,
			deletedAt: new Date(1),
			purgedAt: new Date(2),
			attachments: [],
		},
	]);
	prismaMock.folder.findMany.mockResolvedValue([
		{
			id: F,
			parentId: null,
			name: sym,
			revision: 1,
			deletedAt: null,
			userId: 'user-1',
		},
	]);
	prismaMock.itemUserMeta.findMany.mockResolvedValue([
		{
			userId: 'user-1',
			itemId: I,
			data: sym,
			revision: 2,
			updatedAt: new Date(),
		},
	]);
	prismaMock.itemOrgMeta.findMany.mockResolvedValue([]);
	const response = await call('GET', '/api/v1/sync');
	expect(response.statusCode).toBe(200);
	const body = response.json();
	expect(body.items[0]).toMatchObject({ id: I, data: null, itemKey: null });
	expect(body.items[0].purgedAt).not.toBeNull();
	expect(body.vaults[0].grant).toEqual({ envelope: wrapEnv, keyVersion: 1 });
	expect(body.vaults[0].folders).toBe(sym);
	expect(body.folders[0]).toEqual({
		id: F,
		parentId: null,
		name: sym,
		revision: 1,
		deletedAt: null,
	});
	expect(body.metas).toEqual([{ itemId: I, data: sym, revision: 2 }]);
	expect(body.orgMetas).toEqual([]);
	expect(body.orgs).toEqual([]);
	expect(prismaMock.folder.findMany).toHaveBeenCalledWith({
		where: { userId: 'user-1' },
	});
	expect(prismaMock.itemUserMeta.findMany.mock.calls[0][0].where.userId).toBe(
		'user-1'
	);
});

test('meta is per user: B starts without meta, A’s row is not touched', async () => {
	loginAs('user-b');
	prismaMock.item.findUnique.mockResolvedValue(item);
	grantAs({ role: 'read' });
	prismaMock.itemUserMeta.findUnique.mockResolvedValue(null);
	prismaMock.itemUserMeta.create.mockResolvedValue({});
	const response = await call('PUT', `/api/v1/items/${I}/meta`, {
		payload: { data: sym },
	});
	expect(response.statusCode).toBe(200);
	expect(prismaMock.itemUserMeta.findUnique).toHaveBeenCalledWith({
		where: { userId_itemId: { userId: 'user-b', itemId: I } },
	});
	expect(prismaMock.itemUserMeta.create).toHaveBeenCalledWith({
		data: { userId: 'user-b', itemId: I, data: sym },
	});
});

test('meta PUT without If-Match while a meta exists → 409 S-CF with a MetaDto', async () => {
	prismaMock.item.findUnique.mockResolvedValue(item);
	grantAs({ role: 'read' });
	prismaMock.itemUserMeta.findUnique.mockResolvedValue({
		userId: 'user-1',
		itemId: I,
		data: sym,
		revision: 2,
		updatedAt: new Date(),
	});
	const response = await call('PUT', `/api/v1/items/${I}/meta`, {
		payload: { data: sym },
	});
	expect(response.statusCode).toBe(409);
	expect(response.json().current).toEqual({
		itemId: I,
		data: sym,
		revision: 2,
	});
});
