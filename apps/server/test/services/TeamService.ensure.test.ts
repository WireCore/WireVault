import { expect, test, vi } from 'vitest';
import { ensureAllMembersTeam } from '../../src/services/TeamService';

// A member joining while the org keys are created must not be missed: the
// members are read with a locking read, which sees what committed meanwhile
// and holds back inserts until the team exists.
test('ensureAllMembersTeam reads the members with a shared lock', async () => {
	const queryRaw = vi.fn(async () => [{ userId: 'u1' }, { userId: 'u2' }]);
	const createMany = vi.fn(async () => ({ count: 2 }));
	const tx = {
		team: {
			findFirst: vi.fn(async () => null),
			create: vi.fn(async () => ({ id: 't1', organizationId: 'o1' })),
		},
		teamMember: { createMany },
		member: { findMany: vi.fn(async () => []) },
		auditEvent: { create: vi.fn(async () => ({})) },
		webhook: { findMany: vi.fn(async () => []) },
		$queryRaw: queryRaw,
		$executeRaw: vi.fn(async () => 0),
	};
	await ensureAllMembersTeam(tx as never, 'o1', 'u1');
	const sql = (queryRaw.mock.calls[0] as unknown as [string[]])[0].join('?');
	// Without service accounts (the provisioner never joins the team) and
	// dormant members.
	expect(sql).toMatch(
		/FROM Member m JOIN User u ON u\.id = m\.userId\s+WHERE m\.organizationId = \? AND u\.serviceOrgId IS NULL\s+AND m\.dormantAt IS NULL\s+LOCK IN SHARE MODE/
	);
	expect(
		(
			createMany.mock.calls[0] as unknown as [
				{ data: { userId: string }[] },
			]
		)[0].data.map((d) => d.userId)
	).toEqual(['u1', 'u2']);
});
