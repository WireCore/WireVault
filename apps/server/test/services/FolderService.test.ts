import { beforeEach, expect, test, vi } from 'vitest';
import { Prisma } from '../../src/generated/prisma/client';
import prismaMock from '../helpers/prisma';
import {
	create,
	putMeta,
	remove,
	update,
} from '../../src/services/FolderService';

const folder = (id: string, parentId: string | null = null, revision = 1) => ({
	id,
	userId: 'u',
	parentId,
	name: 'n',
	revision,
	deletedAt: null,
});

beforeEach(() => vi.resetAllMocks());

test('folder cycle → 400 F-CY; folder of another user as parent → 404 F-NF', async () => {
	// a ← b ← c: moving a below c would close a loop.
	const tree: Record<string, ReturnType<typeof folder>> = {
		a: folder('a'),
		b: folder('b', 'a'),
		c: folder('c', 'b'),
	};
	prismaMock.folder.findFirst.mockImplementation(
		async ({ where }: { where: { id: string; userId: string } }) =>
			where.userId === 'u' ? (tree[where.id] ?? null) : null
	);
	await expect(update('u', 'a', 1, { parentId: 'c' })).rejects.toMatchObject({
		status: 400,
		code: 'F-CY',
	});
	await expect(update('u', 'a', 1, { parentId: 'a' })).rejects.toMatchObject({
		code: 'F-CY',
	});
	// Another user's folder is not visible to 'other'.
	await expect(
		create('other', { id: 'x', name: 'n', parentId: 'a' })
	).rejects.toMatchObject({ status: 404, code: 'F-NF' });
	expect(prismaMock.folder.create).not.toHaveBeenCalled();
});

test('deleting a folder marks its subfolders deleted', async () => {
	prismaMock.folder.findFirst.mockResolvedValue(folder('a'));
	prismaMock.folder.updateMany.mockResolvedValue({ count: 1 });
	prismaMock.folder.findMany
		.mockResolvedValueOnce([{ id: 'b' }])
		.mockResolvedValueOnce([{ id: 'c' }])
		.mockResolvedValueOnce([]);
	await remove('u', 'a', 1);
	const calls = prismaMock.folder.updateMany.mock.calls.map(
		(c) => (c[0] as { where: unknown }).where
	);
	expect(calls).toEqual([
		{ id: 'a', userId: 'u', revision: 1 },
		{ id: { in: ['b', 'c'] }, userId: 'u' },
	]);
});

test('folder update with stale revision → 409 S-CF', async () => {
	prismaMock.folder.findFirst.mockResolvedValue(folder('a', null, 5));
	await expect(update('u', 'a', 4, { name: 'x' })).rejects.toMatchObject({
		status: 409,
		code: 'S-CF',
		body: { current: { id: 'a', revision: 5 } },
	});
});

test('item meta: first put needs revision 0, later ones the current revision', async () => {
	prismaMock.item.findUnique.mockResolvedValue({
		id: 'i1',
		vaultId: 'v1',
		purgedAt: null,
	});
	prismaMock.vaultGrant.findFirst.mockResolvedValue({ role: 'read' });
	prismaMock.itemUserMeta.findUnique.mockResolvedValue(null);
	await expect(putMeta('u', 'i1', 2, 'd')).rejects.toMatchObject({
		status: 409,
	});
	await expect(putMeta('u', 'i1', 0, 'd')).resolves.toEqual({ revision: 1 });

	prismaMock.itemUserMeta.findUnique.mockResolvedValue({ revision: 1 });
	prismaMock.itemUserMeta.updateMany.mockResolvedValue({ count: 1 });
	await expect(putMeta('u', 'i1', 1, 'd')).resolves.toEqual({ revision: 2 });

	prismaMock.vaultGrant.findFirst.mockResolvedValue(null);
	await expect(putMeta('u', 'i1', 1, 'd')).rejects.toMatchObject({
		code: 'IT-NF',
	});
});

test('folder create with an existing id, or a P2002 race → 409 F-EX', async () => {
	prismaMock.folder.findUnique.mockResolvedValue(folder('a'));
	await expect(create('u', { id: 'a', name: 'n' })).rejects.toMatchObject({
		status: 409,
		code: 'F-EX',
	});
	prismaMock.folder.findUnique.mockResolvedValue(null);
	prismaMock.folder.create.mockRejectedValue(
		new Prisma.PrismaClientKnownRequestError('dup', {
			code: 'P2002',
			clientVersion: 'x',
		})
	);
	await expect(create('u', { id: 'a', name: 'n' })).rejects.toMatchObject({
		status: 409,
		code: 'F-EX',
	});
});
