import { beforeEach, expect, test, vi } from 'vitest';
import prismaMock from '../helpers/prisma';
import { getEnvelopes as accountEnvelopes } from '../../src/services/KeyService';
import { getEnvelopes as memberEnvelopes } from '../../src/services/MembershipKeyService';

/// What a key rotation re-wraps is read in one read transaction (C-K4): one
/// snapshot, never grants of two different moments.

beforeEach(() => {
	vi.resetAllMocks();
});

/// Exactly the reads of `models`, each once, went into one `$transaction`.
function readTogether(models: { findMany: ReturnType<typeof vi.fn> }[]) {
	expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
	const [reads] = prismaMock.$transaction.mock.calls[0] as [unknown[]];
	expect(reads).toHaveLength(models.length);
	models.forEach((model, i) => {
		expect(model.findMany).toHaveBeenCalledTimes(1);
		expect(reads[i]).toBe(model.findMany.mock.results[0].value);
	});
}

test('the envelopes of a membership key come from one read transaction', async () => {
	prismaMock.member.findUnique.mockResolvedValue({
		id: 'm1',
		role: 'member',
		dormantAt: null,
	});
	prismaMock.vaultGrant.findMany.mockResolvedValue([{ vaultId: 'v1' }]);
	prismaMock.teamKeyGrant.findMany.mockResolvedValue([{ teamId: 't1' }]);
	prismaMock.orgKeyGrant.findMany.mockResolvedValue([{ keyId: 1 }]);

	expect(await memberEnvelopes('u1', 'o1')).toEqual({
		vaultGrants: [{ vaultId: 'v1' }],
		teamKeyGrants: [{ teamId: 't1' }],
		orgKeyGrants: [{ keyId: 1 }],
	});
	readTogether([
		prismaMock.vaultGrant,
		prismaMock.teamKeyGrant,
		prismaMock.orgKeyGrant,
	]);
});

test('the envelopes of an account key come from one read transaction', async () => {
	prismaMock.vaultGrant.findMany.mockResolvedValue([{ vaultId: 'v1' }]);
	prismaMock.membershipKey.findMany.mockResolvedValue([{ memberId: 'm1' }]);

	expect(await accountEnvelopes('u1')).toEqual({
		grants: [{ vaultId: 'v1' }],
		membershipKeys: [{ memberId: 'm1' }],
	});
	readTogether([prismaMock.vaultGrant, prismaMock.membershipKey]);
});
