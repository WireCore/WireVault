import { expect, test } from 'vitest';
import { queueUp, type PendingEntry } from './pendingQueue';

const create = (over: Partial<PendingEntry> = {}): PendingEntry => ({
	id: 'e1',
	kind: 'create',
	itemId: 'a',
	vaultId: 'v1',
	body: {
		id: 'a',
		itemKey: 'ik',
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: 'first',
	},
	base: 'first',
	...over,
});
const update = (id: string, data: string, over: Partial<PendingEntry> = {}) =>
	({
		id,
		kind: 'update',
		itemId: 'a',
		vaultId: 'v1',
		revision: 1,
		itemKeyVersion: 1,
		body: { data, schemaVersion: 1 },
		...over,
	}) as PendingEntry;
const other = update('o1', 'other', { itemId: 'b' });

test('an edit of an item whose create was refused goes in as a new create at the end, never as an edit of an item the server lacks', async () => {
	for (const [error, kept] of [
		// Under a rotated key it stays marked: its key material is old.
		['KEY_ROTATED', 'KEY_ROTATED'],
		['A-NATR', undefined],
	]) {
		// The dead create, and an edit that went in beside it and now gets
		// IT-NF.
		const queue = [
			create({ error, tried: true }),
			other,
			update('e2', 'second', { error: 'IT-NF' }),
		];
		const next = queueUp(queue, update('e3', 'third'));
		expect(next).toEqual([
			other,
			{
				...create({ tried: true }),
				id: 'e3',
				body: { ...create().body!, data: 'third' },
				error: kept,
				retryable: undefined,
			},
		]);
	}
});

test('a create still waiting takes a later edit in place, as before', async () => {
	const next = queueUp([create(), other], update('e2', 'second'));
	expect(next).toEqual([
		{ ...create(), body: { ...create().body!, data: 'second' } },
		other,
	]);
});

test('the dead create being sent right now stays as it is', async () => {
	const dead = create({ error: 'A-NATR' });
	const next = queueUp([dead], update('e2', 'second'), dead.id);
	expect(next).toEqual([dead, update('e2', 'second')]);
});
