import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { call } from '../helpers/app';
import { loginAs } from '../helpers/auth';

const uuid = (n: number) =>
	`0193a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const V = uuid(1);
const sym = 'wv1.xc20p.AAAA.BBBB';
const url = `/api/v1/vaults/${V}/items/import`;
const entry = (n: number, extra: object = {}) => ({
	id: uuid(100 + n),
	itemKey: sym,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: sym,
	...extra,
});

beforeEach(() => {
	vi.resetAllMocks();
	loginAs('user-1');
	prismaMock.sessionKeyProof.findUnique.mockResolvedValue({
		sessionId: 'session-1',
	});
	prismaMock.vaultGrant.findFirst.mockResolvedValue({ role: 'write' });
	prismaMock.item.count.mockResolvedValue(0);
	prismaMock.$transaction.mockImplementation(async (a: unknown) =>
		(a as (t: unknown) => unknown)(prismaMock)
	);
});

test('import creates items with history revisions 1..n, item revision n+1, trash state and meta', async () => {
	const history = [
		{ data: sym, schemaVersion: 1, itemKeyVersion: 1 },
		{ data: sym, schemaVersion: 2, itemKeyVersion: 1 },
	];
	const response = await call('POST', url, {
		payload: {
			items: [entry(1, { history, trashed: true, meta: sym }), entry(2)],
		},
	});
	expect(response.statusCode).toBe(201);
	expect(response.json()).toEqual({ imported: 2 });

	const items = prismaMock.item.createMany.mock.calls.flatMap(
		([a]) => a.data
	);
	expect(items).toHaveLength(2);
	expect(items[0]).toMatchObject({
		id: uuid(101),
		vaultId: V,
		revision: 3,
	});
	expect(items[0].deletedAt).toBeInstanceOf(Date);
	expect(items[1]).toMatchObject({ id: uuid(102), revision: 1 });
	expect(items[1].deletedAt ?? null).toBeNull();

	const rows = prismaMock.itemHistory.createMany.mock.calls.flatMap(
		([a]) => a.data
	);
	expect(rows.map((r) => [r.itemId, r.revision, r.schemaVersion])).toEqual([
		[uuid(101), 1, 1],
		[uuid(101), 2, 2],
	]);
	const metas = prismaMock.itemUserMeta.createMany.mock.calls.flatMap(
		([a]) => a.data
	);
	expect(metas).toEqual([{ userId: 'user-1', itemId: uuid(101), data: sym }]);
});

test('import batch with one existing id → 409 IT-EX and nothing created', async () => {
	prismaMock.item.count.mockResolvedValue(1);
	const response = await call('POST', url, {
		payload: { items: [entry(1), entry(2)] },
	});
	expect(response.statusCode).toBe(409);
	expect(response.json().code).toBe('IT-EX');
	expect(prismaMock.item.createMany).not.toHaveBeenCalled();
	expect(prismaMock.itemHistory.createMany).not.toHaveBeenCalled();
});

test('import over 100 items or with history over 100 → 400 V-IP', async () => {
	const h = { data: sym, schemaVersion: 1, itemKeyVersion: 1 };
	const bad = [
		{ items: Array.from({ length: 101 }, (_, i) => entry(i)) },
		{ items: [entry(1, { history: Array(101).fill(h) })] },
		{ items: [entry(1, { history: [{ ...h, data: 'plain' }] })] },
		{ items: [entry(1, { meta: 'plain' })] },
		{ items: 'x' },
	];
	for (const payload of bad) {
		const response = await call('POST', url, { payload });
		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('V-IP');
	}
	const ok = await call('POST', url, {
		payload: {
			items: Array.from({ length: 100 }, (_, i) =>
				entry(i, { history: Array(100).fill(h) })
			),
		},
	});
	expect(ok.statusCode).toBe(201);
});

test('import without write grant → 403 A-NATR / without grant → 404; without proof → 403 K-PR', async () => {
	const payload = { items: [entry(1)] };
	prismaMock.vaultGrant.findFirst.mockResolvedValue({ role: 'read' });
	let response = await call('POST', url, { payload });
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('A-NATR');

	prismaMock.vaultGrant.findFirst.mockResolvedValue(null);
	response = await call('POST', url, { payload });
	expect(response.statusCode).toBe(404);

	prismaMock.sessionKeyProof.findUnique.mockResolvedValue(null);
	response = await call('POST', url, { payload });
	expect(response.statusCode).toBe(403);
	expect(response.json().code).toBe('K-PR');
	expect(prismaMock.item.createMany).not.toHaveBeenCalled();
});

test('history export pages with after/limit and returns only the vault’s live items', async () => {
	prismaMock.vaultGrant.findFirst.mockResolvedValue({ role: 'read' });
	const row = (n: number) => ({
		id: uuid(500 + n),
		itemId: uuid(100),
		revision: n,
		itemKeyVersion: 1,
		schemaVersion: 1,
		data: sym,
		createdAt: new Date(0),
	});
	prismaMock.itemHistory.findMany.mockResolvedValue([row(1), row(2), row(3)]);
	const response = await call(
		'GET',
		`/api/v1/vaults/${V}/history?after=${uuid(499)}&limit=2`
	);
	expect(response.statusCode).toBe(200);
	const body = response.json<{ entries: { id: string }[]; next: string }>();
	expect(body.entries.map((e) => e.id)).toEqual([uuid(501), uuid(502)]);
	expect(body.next).toBe(uuid(502));
	expect(Object.keys(body.entries[0]).sort()).toEqual(
		[
			'createdAt',
			'data',
			'id',
			'itemId',
			'itemKeyVersion',
			'revision',
			'schemaVersion',
		].sort()
	);
	expect(prismaMock.itemHistory.findMany).toHaveBeenCalledWith(
		expect.objectContaining({
			where: {
				item: { vaultId: V, purgedAt: null },
				id: { gt: uuid(499) },
			},
			orderBy: { id: 'asc' },
			take: 3,
		})
	);

	prismaMock.itemHistory.findMany.mockResolvedValue([row(1)]);
	const last = await call('GET', `/api/v1/vaults/${V}/history`);
	expect(last.json().next).toBeNull();

	for (const query of ['after=x', 'limit=0', 'limit=501']) {
		const bad = await call('GET', `/api/v1/vaults/${V}/history?${query}`);
		expect(bad.statusCode).toBe(400);
		expect(bad.json().code).toBe('V-IP');
	}
	prismaMock.sessionKeyProof.findUnique.mockResolvedValue(null);
	const noProof = await call('GET', `/api/v1/vaults/${V}/history`);
	expect(noProof.json().code).toBe('K-PR');
});

test('PUT item with itemKey but without itemKeyVersion → 400 V-IP', async () => {
	for (const extra of [{ itemKey: sym }, { itemKeyVersion: 2 }]) {
		const response = await call('PUT', `/api/v1/items/${uuid(2)}`, {
			headers: { 'if-match': '"1"' },
			payload: { data: sym, schemaVersion: 1, ...extra },
		});
		expect(response.statusCode).toBe(400);
		expect(response.json().code).toBe('V-IP');
	}
});
