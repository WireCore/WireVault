import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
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

test('an import brings the place of its items; one under another item key refuses the batch', async () => {
	const orgMeta = { data: sym('o'), itemKeyVersion: 1 };
	await items.importItems('u1', V, [entry(1, 0, { orgMeta }), entry(2)]);
	expect(await prisma.itemOrgMeta.findMany()).toMatchObject([
		{ itemId: uuid(1001), ...orgMeta, revision: 1 },
	]);
	await expect(
		items.importItems('u1', V, [
			entry(3),
			entry(4, 0, { orgMeta: { ...orgMeta, itemKeyVersion: 2 } }),
		])
	).rejects.toMatchObject({ status: 400, code: 'V-IP' });
	expect(await prisma.item.count()).toBe(2);
});

test('an import into a data vault takes no place', async () => {
	const data = uuid(2);
	await vaults.create('u1', 1, {
		id: data,
		name: sym('v'),
		keyVersion: 1,
		grant: { envelope: 'wv1.x25519-xc20p.a.b.c' },
		data: true,
	});
	await expect(
		items.importItems('u1', data, [
			entry(1, 0, { orgMeta: { data: sym('o'), itemKeyVersion: 1 } }),
		])
	).rejects.toMatchObject({ status: 400, code: 'IOM-ORG' });
	expect(await prisma.item.count()).toBe(0);
});
