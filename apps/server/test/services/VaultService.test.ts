import { beforeEach, expect, test, vi } from 'vitest';
import { Prisma } from '../../src/generated/prisma/client';
import prismaMock, { grantAs } from '../helpers/prisma';
import {
	create,
	remove,
	update,
	requireAccess,
} from '../../src/services/VaultService';

const vault = {
	id: 'v1',
	name: 'wv1.xc20p.a.b',
	keyVersion: 1,
	travelSafe: false,
	approvalRequired: false,
	revision: 3,
};
const grant = (role: string) => ({ role, keyVersion: 1, envelope: 'e' });

beforeEach(() => {
	vi.resetAllMocks();
	// No account key row: the lock in `create` and `remove` finds none.
	prismaMock.$queryRaw.mockResolvedValue([]);
});

test('user without grant gets 404 for vault and its items', async () => {
	grantAs(null);
	await expect(requireAccess('u', 'v1', 'read')).rejects.toMatchObject({
		status: 404,
		code: 'VA-NF',
	});
	// Items of that vault look the same, see ItemService tests.
});

test('read grant cannot write; write grant cannot update or delete the vault', async () => {
	grantAs(grant('read'));
	await expect(requireAccess('u', 'v1', 'write')).rejects.toMatchObject({
		status: 403,
	});
	grantAs(grant('write'));
	await expect(update('u', 'v1', 3, { name: 'n' })).rejects.toMatchObject({
		status: 403,
	});
	await expect(remove('u', 'v1', 3)).rejects.toMatchObject({ status: 403 });
	expect(prismaMock.vault.updateMany).not.toHaveBeenCalled();
});

test('create gives the owner a manage grant in one transaction', async () => {
	prismaMock.vault.findUnique.mockResolvedValue(null);
	prismaMock.vault.create.mockResolvedValue(vault);
	prismaMock.vaultGrant.create.mockResolvedValue(grant('manage'));
	await create('u', 1, {
		id: 'v1',
		name: 'n',
		keyVersion: 1,
		grant: { envelope: 'e' },
	});
	expect(prismaMock.$transaction).toHaveBeenCalled();
	expect(prismaMock.vaultGrant.create).toHaveBeenCalledWith({
		data: expect.objectContaining({
			granteeType: 'user',
			granteeId: 'u',
			role: 'manage',
		}),
	});
});

test('update with stale revision → 409 S-CF with current vault', async () => {
	grantAs(grant('manage'));
	prismaMock.vault.updateMany.mockResolvedValue({ count: 0 });
	prismaMock.vault.findUnique.mockResolvedValue(vault);
	await expect(update('u', 'v1', 2, { name: 'n' })).rejects.toMatchObject({
		status: 409,
		code: 'S-CF',
		body: { current: { id: 'v1', revision: 3 } },
	});
});

test('vault delete with live items → 409 VA-NE', async () => {
	grantAs(grant('manage'));
	prismaMock.item.count.mockResolvedValue(2);
	await expect(remove('u', 'v1', 3)).rejects.toMatchObject({
		status: 409,
		code: 'VA-NE',
	});
	expect(prismaMock.vault.deleteMany).not.toHaveBeenCalled();
});

test('an orgGrant without orgId is 400 V-IP, not silently dropped', async () => {
	await expect(
		create('u', 1, {
			id: 'v1',
			name: 'n',
			keyVersion: 1,
			grant: { envelope: 'e' },
			orgGrant: { envelope: 'e', orgKeyId: 1 },
		})
	).rejects.toMatchObject({ status: 400, code: 'V-IP' });
	expect(prismaMock.vault.create).not.toHaveBeenCalled();
});

test('create with an existing vault id, or a P2002 race → 409 VA-EX', async () => {
	const input = {
		id: 'v1',
		name: 'n',
		keyVersion: 1,
		grant: { envelope: 'e' },
	};
	prismaMock.vault.findUnique.mockResolvedValue(vault);
	await expect(create('u', 1, input)).rejects.toMatchObject({
		status: 409,
		code: 'VA-EX',
	});
	prismaMock.vault.findUnique.mockResolvedValue(null);
	prismaMock.vault.create.mockRejectedValue(
		new Prisma.PrismaClientKnownRequestError('dup', {
			code: 'P2002',
			clientVersion: 'x',
		})
	);
	await expect(create('u', 1, input)).rejects.toMatchObject({
		status: 409,
		code: 'VA-EX',
	});
});

test('remove locks the vault row before it counts items', async () => {
	grantAs(grant('manage'));
	prismaMock.item.count.mockResolvedValue(0);
	prismaMock.vault.deleteMany.mockResolvedValue({ count: 1 });
	const order: string[] = [];
	prismaMock.$queryRaw.mockImplementation(
		async (sql: TemplateStringsArray) => {
			order.push(sql.join('?'));
			return [];
		}
	);
	prismaMock.item.count.mockImplementation(async () => {
		order.push('count');
		return 0;
	});
	await remove('u', 'v1', 3);
	// The account key row (a private vault), then the vault row.
	expect(order[0]).toMatch(/FROM UserKeys .*FOR UPDATE/s);
	expect(order[1]).toMatch(/FROM Vault .*FOR UPDATE/s);
	expect(order[2]).toBe('count');
});

test('an unknown role string is denied, not waved through', async () => {
	grantAs(grant('owner'));
	await expect(requireAccess('u', 'v1', 'read')).rejects.toMatchObject({
		status: 403,
	});
});
