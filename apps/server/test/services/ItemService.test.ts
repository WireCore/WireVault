import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock, { grantAs } from '../helpers/prisma';
import {
	create,
	history,
	purge,
	trash,
	update,
} from '../../src/services/ItemService';
import { parseIfMatch } from '../../src/utils/revision';

const item = (over = {}) => ({
	id: 'i1',
	vaultId: 'v1',
	itemKey: 'k',
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: 'old',
	revision: 4,
	deletedAt: null,
	purgedAt: null,
	...over,
});
const allow = (role = 'write') => grantAs({ role });

beforeEach(() => vi.resetAllMocks());

test('user without grant gets 404 for items of the vault', async () => {
	prismaMock.item.findUnique.mockResolvedValue(item());
	grantAs(null);
	await expect(update('u', 'i1', 4, { data: 'x' })).rejects.toMatchObject({
		status: 404,
		code: 'IT-NF',
	});
	await expect(history('u', 'i1')).rejects.toMatchObject({ status: 404 });
});

test('update with stale revision → 409 S-CF with current item', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(item());
	await expect(update('u', 'i1', 3, { data: 'x' })).rejects.toMatchObject({
		status: 409,
		code: 'S-CF',
		body: { current: { id: 'i1', revision: 4 } },
	});
	expect(prismaMock.item.updateMany).not.toHaveBeenCalled();
});

test('a parallel change that wins the update gives 409 too', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(item());
	prismaMock.item.updateMany.mockResolvedValue({ count: 0 });
	await expect(update('u', 'i1', 4, { data: 'x' })).rejects.toMatchObject({
		status: 409,
		code: 'S-CF',
	});
	expect(prismaMock.itemHistory.create).not.toHaveBeenCalled();
});

test('update stores the previous data in ItemHistory and keeps at most 100', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(item());
	prismaMock.item.updateMany.mockResolvedValue({ count: 1 });
	// 101 versions, newest first: the oldest goes.
	prismaMock.$queryRaw.mockResolvedValue(
		Array.from({ length: 101 }, (_, i) => ({ id: `h${i}`, size: 1n }))
	);
	await expect(update('u', 'i1', 4, { data: 'new' })).resolves.toEqual({
		revision: 5,
	});
	expect(prismaMock.item.updateMany).toHaveBeenCalledWith({
		where: { id: 'i1', revision: 4 },
		data: {
			data: 'new',
			editedAt: expect.any(Date),
			revision: { increment: 1 },
		},
	});
	expect(prismaMock.itemHistory.create).toHaveBeenCalledWith({
		data: {
			itemId: 'i1',
			revision: 4,
			itemKeyVersion: 1,
			schemaVersion: 1,
			data: 'old',
		},
	});
	expect(prismaMock.itemHistory.deleteMany).toHaveBeenCalledWith({
		where: { id: { in: ['h100'] } },
	});
});

test('update drops the oldest versions beyond 3.5 MiB of data and history', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(item());
	prismaMock.item.updateMany.mockResolvedValue({ count: 1 });
	const data = 'n'.repeat(600_000);
	// Newest first: 600 000 + 3 000 000 fits, the next 70 017 bytes not.
	prismaMock.$queryRaw.mockResolvedValue([
		{ id: 'h3', size: 3_000_000n },
		{ id: 'h2', size: 70_017n },
		{ id: 'h1', size: 1n },
	]);
	await update('u', 'i1', 4, { data });
	expect(prismaMock.itemHistory.deleteMany).toHaveBeenCalledWith({
		where: { id: { in: ['h2', 'h1'] } },
	});
});

test('purge only from trash (IT-TR), clears data and itemKey, deletes history, keeps tombstone', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(item());
	await expect(purge('u', 'i1', 4)).rejects.toMatchObject({
		status: 409,
		code: 'IT-TR',
	});

	prismaMock.item.findUnique.mockResolvedValue(
		item({ deletedAt: new Date() })
	);
	prismaMock.item.updateMany.mockResolvedValue({ count: 1 });
	// No attachments to drop.
	prismaMock.$queryRaw.mockResolvedValue([]);
	await purge('u', 'i1', 4);
	const { data } = prismaMock.item.updateMany.mock.calls[0][0] as {
		data: Record<string, unknown>;
	};
	expect(data).toMatchObject({ data: null, itemKey: null });
	expect(data.purgedAt).toBeInstanceOf(Date);
	expect(prismaMock.itemHistory.deleteMany).toHaveBeenCalledWith({
		where: { itemId: 'i1' },
	});
	expect(prismaMock.itemUserMeta.deleteMany).toHaveBeenCalledWith({
		where: { itemId: 'i1' },
	});
	expect(prismaMock.itemOrgMeta.deleteMany).toHaveBeenCalledWith({
		where: { itemId: 'i1' },
	});
	expect(prismaMock.item.delete).not.toHaveBeenCalled();
});

test('changes to a tombstone → 404 IT-NF', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(
		item({ purgedAt: new Date(), data: null })
	);
	await expect(trash('u', 'i1', 4)).rejects.toMatchObject({
		status: 404,
		code: 'IT-NF',
	});
});

test('create with an existing item id → 409 IT-EX', async () => {
	allow();
	prismaMock.item.findUnique.mockResolvedValue(item());
	await expect(create('u', { ...item(), id: 'i1' })).rejects.toMatchObject({
		status: 409,
		code: 'IT-EX',
	});
	expect(prismaMock.item.create).not.toHaveBeenCalled();
});

test('parseIfMatch: missing → 428 S-PR, quoted number accepted', () => {
	expect(() => parseIfMatch(undefined)).toThrowError(
		expect.objectContaining({ status: 428, code: 'S-PR' })
	);
	expect(parseIfMatch('"7"')).toBe(7);
	expect(() => parseIfMatch('7')).toThrowError(
		expect.objectContaining({ status: 400 })
	);
});
