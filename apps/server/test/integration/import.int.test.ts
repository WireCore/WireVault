import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import * as folders from '../../src/services/FolderService';
import * as items from '../../src/services/ItemService';
import * as vaults from '../../src/services/VaultService';

const uuid = (n: number) =>
	`0193a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const V = uuid(1);
const sym = (n: number | string) => `wv1.xc20p.${n}.BBBB`;
const entry = (n: number, history = 0, extra: object = {}) => ({
	id: uuid(1000 + n),
	itemKey: sym('k'),
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: sym(`d${n}`),
	history: Array.from({ length: history }, (_, i) => ({
		data: sym(`h${n}x${i}`),
		schemaVersion: 1,
		itemKeyVersion: 1,
	})),
	...extra,
});

beforeEach(async () => {
	await prisma.user.deleteMany();
	await prisma.vault.deleteMany();
	for (const id of ['u1', 'u2']) {
		await prisma.user.create({
			data: { id, name: id, email: `${id}@example.com` },
		});
	}
	await vaults.create('u1', 1, {
		id: V,
		name: sym('v'),
		keyVersion: 1,
		grant: { envelope: 'wv1.x25519-xc20p.a.b.c' },
	});
});

test('three batches import against the real DB; history pages out; a clash creates nothing', async () => {
	const timings: number[] = [];
	for (let batch = 0; batch < 3; batch++) {
		const list = Array.from({ length: 100 }, (_, i) =>
			entry(batch * 100 + i, batch === 2 ? 100 : 2, {
				trashed: i === 0,
				meta: i === 1 ? sym('m') : undefined,
			})
		);
		const start = performance.now();
		await items.importItems('u1', V, list);
		timings.push(Math.round(performance.now() - start));
	}
	process.stdout.write(`import batch timings ms: ${timings.join(', ')}\n`);
	expect(Math.max(...timings)).toBeLessThan(10_000);

	expect(await prisma.item.count()).toBe(300);
	expect(await prisma.itemHistory.count()).toBe(100 * 2 * 2 + 100 * 100);
	const first = await prisma.item.findUniqueOrThrow({
		where: { id: uuid(1000) },
	});
	expect(first.revision).toBe(3);
	expect(first.deletedAt).not.toBeNull();
	const last = await prisma.item.findUniqueOrThrow({
		where: { id: uuid(1200) },
	});
	expect(last.revision).toBe(101);
	const rows = await prisma.itemHistory.findMany({
		where: { itemId: uuid(1200) },
		orderBy: { revision: 'asc' },
	});
	expect(rows.map((h) => h.data).slice(0, 2)).toEqual([
		sym('h200x0'),
		sym('h200x1'),
	]);
	expect(await prisma.itemUserMeta.count({ where: { userId: 'u1' } })).toBe(
		3
	);

	// One known id in a fresh batch: nothing of it lands.
	await expect(
		items.importItems('u1', V, [entry(900), entry(0)])
	).rejects.toMatchObject({ status: 409, code: 'IT-EX' });
	expect(await prisma.item.count()).toBe(300);
	// The same id twice in one batch fails as a whole as well.
	await expect(
		items.importItems('u1', V, [entry(901), entry(901)])
	).rejects.toMatchObject({ code: 'IT-EX' });
	expect(await prisma.item.count()).toBe(300);

	const seen: string[] = [];
	let after: string | undefined;
	do {
		const page = await items.exportHistory('u1', V, after, 500);
		seen.push(...page.entries.map((e) => e.id));
		after = page.next ?? undefined;
	} while (after);
	expect(seen).toHaveLength(100 * 2 * 2 + 100 * 100);
	expect(seen).toEqual([...seen].sort());

	// A purged item drops out of the export.
	await items.trash('u1', uuid(1001), 3);
	await items.purge('u1', uuid(1001), 4);
	const all = (await items.exportHistory('u1', V, undefined, 500)).entries;
	expect(all.every((e) => e.itemId !== uuid(1001))).toBe(true);
});

test('two concurrent cross moves A→B and B→A: exactly one wins, never a cycle', async () => {
	for (let round = 0; round < 8; round++) {
		await prisma.folder.deleteMany();
		const [a, b] = [uuid(10 + round * 2), uuid(11 + round * 2)];
		await folders.create('u1', { id: a, name: 'a' });
		await folders.create('u1', { id: b, name: 'b' });
		const results = await Promise.allSettled([
			folders.update('u1', a, 1, { parentId: b }),
			folders.update('u1', b, 1, { parentId: a }),
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		expect(results.find((r) => r.status === 'rejected')).toMatchObject({
			reason: { code: expect.stringMatching(/^(F-CY|S-CF)$/) },
		});
		const rows = await prisma.folder.findMany();
		expect(rows.filter((f) => f.parentId)).toHaveLength(1);
	}
});

test('move or create under B racing remove of B: never a live folder under a deleted parent', async () => {
	for (let round = 0; round < 8; round++) {
		await prisma.folder.deleteMany();
		const [a, b, c] = [
			uuid(300 + round * 3),
			uuid(301 + round * 3),
			uuid(302 + round * 3),
		];
		await folders.create('u1', { id: a, name: 'a' });
		await folders.create('u1', { id: b, name: 'b' });
		await Promise.allSettled([
			folders.update('u1', a, 1, { parentId: b }),
			folders.create('u1', { id: c, name: 'c', parentId: b }),
			folders.remove('u1', b, 1),
		]);
		const rows = await prisma.folder.findMany();
		const deleted = new Set(
			rows.filter((f) => f.deletedAt).map((f) => f.id)
		);
		for (const f of rows) {
			if (!f.deletedAt && f.parentId) {
				expect(deleted.has(f.parentId)).toBe(false);
			}
		}
	}
});
