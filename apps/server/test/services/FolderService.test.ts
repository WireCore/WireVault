import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock, { grantAs } from '../helpers/prisma';
import { putMeta, remove } from '../../src/services/FolderService';

const folder = (id: string, parentId: string | null = null, revision = 1) => ({
	id,
	userId: 'u',
	parentId,
	name: 'n',
	revision,
	deletedAt: null,
});

beforeEach(() => vi.resetAllMocks());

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

test('folder delete with stale revision → 409 S-CF', async () => {
	prismaMock.folder.findFirst.mockResolvedValue(folder('a', null, 5));
	await expect(remove('u', 'a', 4)).rejects.toMatchObject({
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
	grantAs({ role: 'read' });
	prismaMock.itemUserMeta.findUnique.mockResolvedValue(null);
	await expect(putMeta('u', 'i1', 2, 'd')).rejects.toMatchObject({
		status: 409,
	});
	await expect(putMeta('u', 'i1', 0, 'd')).resolves.toEqual({ revision: 1 });

	prismaMock.itemUserMeta.findUnique.mockResolvedValue({ revision: 1 });
	prismaMock.itemUserMeta.updateMany.mockResolvedValue({ count: 1 });
	await expect(putMeta('u', 'i1', 1, 'd')).resolves.toEqual({ revision: 2 });

	grantAs(null);
	await expect(putMeta('u', 'i1', 1, 'd')).rejects.toMatchObject({
		code: 'IT-NF',
	});
});
