import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import * as folders from '../../src/services/FolderService';
import * as items from '../../src/services/ItemService';
import * as vaults from '../../src/services/VaultService';
import { waitForStatement } from '../helpers/locks';

const uuid = (n: number) =>
	`0193a000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const V = uuid(1);
const I = uuid(2);
const fields = {
	itemKey: 'wv1.xc20p.a.b',
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
};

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
		name: 'wv1.xc20p.a.b',
		keyVersion: 1,
		grant: { envelope: 'wv1.x25519-xc20p.a.b.c' },
	});
	await items.create('u1', { ...fields, id: I, vaultId: V, data: 'd0' });
});

test('two updates with the same revision: exactly one wins, history keeps the loser out', async () => {
	const results = await Promise.allSettled([
		items.update('u1', I, 1, { data: 'a' }),
		items.update('u1', I, 1, { data: 'b' }),
	]);
	expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
	const lost = results.find((r) => r.status === 'rejected');
	expect(lost).toMatchObject({ reason: { status: 409, code: 'S-CF' } });
	expect(await prisma.itemHistory.count({ where: { itemId: I } })).toBe(1);
});

test('a vault picture is set, kept on a rename and removed', async () => {
	const icon = async () =>
		(await prisma.vault.findUniqueOrThrow({ where: { id: V } })).icon;
	await vaults.update('u1', V, 1, { icon: 'wv1.xc20p.i.i' });
	expect(await icon()).toBe('wv1.xc20p.i.i');
	await vaults.update('u1', V, 2, { name: 'wv1.xc20p.c.d' });
	expect(await icon()).toBe('wv1.xc20p.i.i');
	await vaults.update('u1', V, 3, { icon: null });
	expect(await icon()).toBeNull();
});

test('history is trimmed to 100, purge leaves a tombstone', async () => {
	for (let rev = 1; rev <= 105; rev++) {
		await items.update('u1', I, rev, { data: `d${rev}` });
	}
	const rows = await prisma.itemHistory.findMany({ where: { itemId: I } });
	expect(rows).toHaveLength(100);
	expect(Math.min(...rows.map((r) => r.revision))).toBe(6);

	await items.trash('u1', I, 106);
	await items.purge('u1', I, 107);
	const tomb = await prisma.item.findUniqueOrThrow({ where: { id: I } });
	expect(tomb).toMatchObject({ data: null, itemKey: null, revision: 108 });
	expect(tomb.purgedAt).not.toBeNull();
	expect(await prisma.itemHistory.count({ where: { itemId: I } })).toBe(0);
	await expect(items.trash('u1', I, 108)).rejects.toMatchObject({
		code: 'IT-NF',
	});
});

test('other user: 404; vault delete needs all items purged', async () => {
	await expect(vaults.requireAccess('u2', V, 'read')).rejects.toMatchObject({
		status: 404,
	});
	await expect(vaults.remove('u1', V, 1)).rejects.toMatchObject({
		code: 'VA-NE',
	});
	await items.trash('u1', I, 1);
	await items.purge('u1', I, 2);
	await vaults.remove('u1', V, 1);
	expect(await prisma.vault.count()).toBe(0);
});

test('a folder tree has its own revision; a rename leaves it', async () => {
	const row = () => prisma.vault.findUniqueOrThrow({ where: { id: V } });
	expect(await row()).toMatchObject({ folders: null, foldersRevision: 0 });
	const put = (revision: number, data: string) =>
		vaults.putFolders('u1', V, revision, { data, keyVersion: 1 });
	expect(await put(0, 'wv1.xc20p.f.1')).toEqual({ revision: 1 });
	await vaults.update('u1', V, 1, { name: 'wv1.xc20p.c.d' });
	expect(await put(1, 'wv1.xc20p.f.2')).toEqual({ revision: 2 });
	expect(await row()).toMatchObject({
		folders: 'wv1.xc20p.f.2',
		foldersRevision: 2,
		revision: 2,
	});
	expect((await vaults.listForUser('u1'))[0]).toMatchObject({
		folders: 'wv1.xc20p.f.2',
		foldersRevision: 2,
	});
});

test('a key version that changed while a folder write waited for a private vault → 409 RO-VER', async () => {
	let written: Promise<unknown> | undefined;
	await prisma.$transaction(async (tx) => {
		await tx.vault.update({ where: { id: V }, data: { keyVersion: 2 } });
		written = vaults
			.putFolders('u1', V, 0, { data: 'wv1.xc20p.f.1', keyVersion: 1 })
			.catch((error: unknown) => error);
		await waitForStatement(tx, 'FROM Vault WHERE id = % FOR UPDATE');
	});
	expect(await written).toMatchObject({ status: 409, code: 'RO-VER' });
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: V } })
	).toMatchObject({ folders: null, foldersRevision: 0 });
});

test('folder subtree delete and item meta revisions', async () => {
	await prisma.folder.createMany({
		data: [
			{ id: uuid(10), userId: 'u1', name: 'a' },
			{ id: uuid(11), userId: 'u1', name: 'b', parentId: uuid(10) },
		],
	});
	await folders.remove('u1', uuid(10), 1);
	const rows = await prisma.folder.findMany();
	expect(rows.every((f) => f.deletedAt)).toBe(true);

	await folders.putMeta('u1', I, 0, 'm1');
	await expect(folders.putMeta('u1', I, 0, 'm2')).rejects.toMatchObject({
		code: 'S-CF',
	});
	await folders.putMeta('u1', I, 1, 'm2');
});

test('item create racing a vault remove: never a live item cascaded away', async () => {
	await items.trash('u1', I, 1);
	await items.purge('u1', I, 2);
	for (let round = 0; round < 10; round++) {
		const vid = uuid(100 + round);
		const iid = uuid(200 + round);
		await vaults.create('u1', 1, {
			id: vid,
			name: 'wv1.xc20p.a.b',
			keyVersion: 1,
			grant: { envelope: 'wv1.x25519-xc20p.a.b.c' },
		});
		const [create, remove] = await Promise.allSettled([
			items.create('u1', { ...fields, id: iid, vaultId: vid, data: 'x' }),
			vaults.remove('u1', vid, 1),
		]);
		const item = await prisma.item.findUnique({ where: { id: iid } });
		const vault = await prisma.vault.findUnique({ where: { id: vid } });
		if (item) {
			expect(vault).not.toBeNull();
			expect(remove).toMatchObject({ reason: { code: 'VA-NE' } });
		} else {
			expect(vault).toBeNull();
			expect(create).toMatchObject({ reason: { status: 404 } });
		}
	}
});
