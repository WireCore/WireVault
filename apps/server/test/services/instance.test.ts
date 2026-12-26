import { describe, expect, test } from 'vitest';
import prismaMock from '../helpers/prisma';
import {
	decideRole,
	describe as describeInstance,
	inRegistration,
	lockRegistration,
} from '../../src/services/InstanceService';
import { hashToken } from '../../src/services/InviteService';

const tx = prismaMock as never;
const future = () => new Date(Date.now() + 3_600_000);

function invite(over: Record<string, unknown> = {}) {
	return {
		id: 'inv-1',
		tokenHash: hashToken('tok'),
		email: null,
		expiresAt: future(),
		usedAt: null,
		...over,
	};
}

describe('decideRole', () => {
	test('first account becomes admin', async () => {
		prismaMock.user.count.mockResolvedValue(0);
		expect(await decideRole('a@x', undefined, tx)).toBe('admin');
	});

	test('second account without invite is refused with I-RQ', async () => {
		prismaMock.user.count.mockResolvedValue(1);
		await expect(decideRole('b@x', undefined, tx)).rejects.toMatchObject({
			status: 403,
			code: 'I-RQ',
		});
	});

	test('valid invite is consumed and gives user', async () => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.instanceInvite.findUnique.mockResolvedValue(invite());
		prismaMock.instanceInvite.updateMany.mockResolvedValue({ count: 1 });
		expect(await decideRole('b@x', 'tok', tx)).toBe('user');
		expect(prismaMock.instanceInvite.findUnique).toHaveBeenCalledWith({
			where: { tokenHash: hashToken('tok') },
		});
		expect(prismaMock.instanceInvite.updateMany).toHaveBeenCalledWith({
			where: { id: 'inv-1', usedAt: null },
			data: { usedAt: expect.any(Date) },
		});
	});

	test.each([
		['unknown', null],
		['expired', invite({ expiresAt: new Date(Date.now() - 1000) })],
		['used', invite({ usedAt: new Date() })],
	])('%s invite gives I-IV', async (_name, found) => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.instanceInvite.findUnique.mockResolvedValue(found);
		await expect(decideRole('b@x', 'tok', tx)).rejects.toMatchObject({
			status: 403,
			code: 'I-IV',
		});
		expect(prismaMock.instanceInvite.updateMany).not.toHaveBeenCalled();
	});

	test('an invite lost to a racing claim gives I-IV', async () => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.instanceInvite.findUnique.mockResolvedValue(invite());
		prismaMock.instanceInvite.updateMany.mockResolvedValue({ count: 0 });
		await expect(decideRole('b@x', 'tok', tx)).rejects.toMatchObject({
			code: 'I-IV',
		});
	});

	test('invite bound to another email gives I-EM, case-insensitive match passes', async () => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.instanceInvite.findUnique.mockResolvedValue(
			invite({ email: 'Bob@Example.com' })
		);
		prismaMock.instanceInvite.updateMany.mockResolvedValue({ count: 1 });
		await expect(
			decideRole('eve@example.com', 'tok', tx)
		).rejects.toMatchObject({ status: 403, code: 'I-EM' });
		expect(await decideRole('bob@example.COM', 'tok', tx)).toBe('user');
	});

	const orgInvitation = (over: Record<string, unknown> = {}) => ({
		id: 'oi-1',
		email: 'bob@example.com',
		status: 'pending',
		expiresAt: future(),
		...over,
	});

	test('a pending org invitation for the same email gives user and is not used up', async () => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.invitation.findUnique.mockResolvedValue(orgInvitation());
		expect(await decideRole('Bob@Example.com', undefined, tx, 'oi-1')).toBe(
			'user'
		);
		expect(prismaMock.invitation.findUnique).toHaveBeenCalledWith({
			where: { id: 'oi-1' },
		});
		expect(prismaMock.invitation.update).not.toHaveBeenCalled();
		expect(prismaMock.invitation.updateMany).not.toHaveBeenCalled();
	});

	test.each([
		['unknown', null],
		['expired', orgInvitation({ expiresAt: new Date(Date.now() - 1000) })],
		['cancelled', orgInvitation({ status: 'canceled' })],
		['accepted', orgInvitation({ status: 'accepted' })],
	])('%s org invitation gives I-IV', async (_name, found) => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.invitation.findUnique.mockResolvedValue(found);
		await expect(
			decideRole('bob@example.com', undefined, tx, 'oi-1')
		).rejects.toMatchObject({ status: 403, code: 'I-IV' });
	});

	test('an org invitation for another email gives I-EM', async () => {
		prismaMock.user.count.mockResolvedValue(1);
		prismaMock.invitation.findUnique.mockResolvedValue(orgInvitation());
		await expect(
			decideRole('eve@example.com', undefined, tx, 'oi-1')
		).rejects.toMatchObject({ status: 403, code: 'I-EM' });
	});

	test('concurrent first sign-ups: the locked second one sees the first account', async () => {
		// Under the lock the calls run one after the other; the second sees
		// what the first committed.
		prismaMock.user.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
		expect(await decideRole('a@x', undefined, tx)).toBe('admin');
		await expect(decideRole('b@x', undefined, tx)).rejects.toMatchObject({
			code: 'I-RQ',
		});
	});
});

describe('lockRegistration', () => {
	test('locks the row with FOR UPDATE', async () => {
		prismaMock.$queryRaw.mockResolvedValue([{ key: 'registration-lock' }]);
		await lockRegistration(tx);
		const [strings] = prismaMock.$queryRaw.mock.calls[0] as [string[]];
		expect(strings.join('')).toMatch(/FOR UPDATE/);
		expect(strings.join('')).toMatch(/registration-lock/);
	});

	test('refuses when the lock row is missing', async () => {
		prismaMock.$queryRaw.mockResolvedValue([]);
		await expect(lockRegistration(tx)).rejects.toThrow(/lock row/);
	});
});

describe('inRegistration', () => {
	test('locks first, then runs the sign-up', async () => {
		const order: string[] = [];
		prismaMock.$queryRaw.mockImplementation(async () => {
			order.push('lock');
			return [{ key: 'registration-lock' }];
		});
		const response = await inRegistration('tok', async () => {
			order.push('sign-up');
			return new Response('{}', { status: 200 });
		});
		expect(response.status).toBe(200);
		expect(order).toEqual(['lock', 'sign-up']);
	});

	test('a refused sign-up rolls the transaction back and returns the answer', async () => {
		prismaMock.$queryRaw.mockResolvedValue([{ key: 'registration-lock' }]);
		let rolledBack = false;
		prismaMock.$transaction.mockImplementation((async (
			callback: (client: unknown) => Promise<unknown>
		) => {
			try {
				return await callback(prismaMock);
			} catch (error) {
				rolledBack = true;
				throw error;
			}
		}) as never);
		const response = await inRegistration(undefined, async () =>
			Response.json({ code: 'I-IV' }, { status: 403 })
		);
		expect(rolledBack).toBe(true);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ code: 'I-IV' });
	});
});

describe('describe', () => {
	test('reports setup without accounts, invite afterwards', async () => {
		prismaMock.instanceSetting.findMany.mockResolvedValue([]);
		prismaMock.user.count.mockResolvedValueOnce(0);
		expect(await describeInstance()).toEqual({
			authMode: 'local',
			registration: 'setup',
			mail: false,
			require2fa: false,
			attachmentMaxFileBytes: 25 * 1024 * 1024,
			sendMaxFileBytes: 25 * 1024 * 1024,
			publicUrl: 'https://vault.example.com',
			version: expect.stringMatching(/^\d+\.\d+\.\d+/),
			minMobileVersion: '0.1.0',
		});
		prismaMock.user.count.mockResolvedValueOnce(2);
		expect(await describeInstance()).toEqual({
			authMode: 'local',
			registration: 'invite',
			mail: false,
			require2fa: false,
			attachmentMaxFileBytes: 25 * 1024 * 1024,
			sendMaxFileBytes: 25 * 1024 * 1024,
			publicUrl: 'https://vault.example.com',
			version: expect.stringMatching(/^\d+\.\d+\.\d+/),
			minMobileVersion: '0.1.0',
		});
	});
});
