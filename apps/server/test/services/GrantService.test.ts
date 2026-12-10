import { beforeEach, expect, test, vi } from 'vitest';
import { Prisma } from '../../src/generated/prisma/client';
import prismaMock from '../helpers/prisma';
import { create, revoke, update } from '../../src/services/GrantService';
import { remove } from '../../src/services/VaultService';

// The caller manages the org vault v1 through their member grant.
const member = {
	id: 'm1',
	organizationId: 'o1',
	role: 'member',
	organization: { orgKey: null },
	orgKeyGrants: [],
};
const manage = {
	id: 'g1',
	vaultId: 'v1',
	granteeType: 'member',
	granteeId: 'm1',
	role: 'manage',
	keyVersion: 1,
	envelope: 'e',
	vault: { id: 'v1', ownerOrgId: 'o1', keyVersion: 1 },
};

/// The transaction client: its own access reads, the rest shared.
let tx: typeof prismaMock;

beforeEach(() => {
	vi.resetAllMocks();
	// The access check before the transaction passes.
	prismaMock.member.findMany.mockResolvedValue([member]);
	prismaMock.vaultGrant.findMany.mockResolvedValue([manage]);
	tx = {
		...prismaMock,
		member: { ...prismaMock.member, findMany: vi.fn() },
		vaultGrant: { ...prismaMock.vaultGrant, findMany: vi.fn() },
	};
	prismaMock.$transaction.mockImplementation(async (fn: unknown) =>
		(fn as (t: unknown) => unknown)(tx)
	);
	prismaMock.$queryRaw.mockResolvedValue([{ adminsSeeAllVaults: 1 }]);
	prismaMock.vault.findMany.mockResolvedValue([]);
	tx.member.findMany.mockResolvedValue([member]);
	// No teams: no team paths, no team grants that manage.
	prismaMock.team.findMany.mockResolvedValue([]);
	prismaMock.teamKey.findMany.mockResolvedValue([]);
});

const changes: [string, () => Promise<unknown>][] = [
	[
		'grant',
		() =>
			create('u', 'v1', {
				memberId: 'm2',
				role: 'manage',
				keyVersion: 1,
				envelope: 'e',
			}),
	],
	['role change', () => update('u', 'v1', 'g2', 'manage')],
	['revoke', () => revoke('u', 'v1', 'g2')],
	['vault delete', () => remove('u', 'v1', 1)],
];

test.each(changes)(
	'%s: a caller revoked while waiting for the org lock is refused',
	async (_name, change) => {
		// Revoked meanwhile: the transaction no longer sees the grant.
		tx.vaultGrant.findMany.mockResolvedValue([]);
		await expect(change()).rejects.toMatchObject({
			status: 404,
			code: 'VA-NF',
		});
		// Checked once before and once inside, after the lock.
		expect(prismaMock.vaultGrant.findMany).toHaveBeenCalledTimes(1);
		expect(tx.vaultGrant.findMany).toHaveBeenCalledTimes(1);
		// The org lock comes first in the transaction, the check after it.
		expect(
			tx.vaultGrant.findMany.mock.invocationCallOrder[0]
		).toBeGreaterThan(prismaMock.$queryRaw.mock.invocationCallOrder[0]);
		const [lock] = prismaMock.$queryRaw.mock.calls[0] as [string[]];
		expect(lock.join('?')).toMatch(
			/FROM OrgKey WHERE orgId = \? FOR UPDATE/
		);
		for (const write of [
			prismaMock.vaultGrant.create,
			prismaMock.vaultGrant.update,
			prismaMock.vaultGrant.delete,
			prismaMock.vault.deleteMany,
			prismaMock.keyRequest.deleteMany,
			prismaMock.auditEvent.create,
		]) {
			expect(write).not.toHaveBeenCalled();
		}
	}
);

test('a grant for a vault deleted meanwhile is 404 VA-NF, not a 500', async () => {
	tx.vaultGrant.findMany.mockResolvedValue([manage]);
	prismaMock.member.findFirst.mockResolvedValue({
		id: 'm2',
		membershipKey: {},
		user: { name: 'b', email: 'b@example.com' },
	});
	prismaMock.vaultGrant.count.mockResolvedValue(0);
	prismaMock.vaultGrant.create.mockRejectedValue(
		new Prisma.PrismaClientKnownRequestError('fk', {
			code: 'P2003',
			clientVersion: 'x',
		})
	);
	await expect(
		create('u', 'v1', {
			memberId: 'm2',
			role: 'read',
			keyVersion: 1,
			envelope: 'e',
		})
	).rejects.toMatchObject({ status: 404, code: 'VA-NF' });
});
