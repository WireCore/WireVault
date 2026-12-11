import { parseLimits, type Limits, type Plan } from 'lib/wirecloud';
import { record } from 'services/AuditService';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
/// A `WcPlan` row belongs to exactly one of an organisation and an account.
type Scope = { orgId: string } | { userId: string };

/// The plan limits of an organisation or an account; none without a plan.
export async function limitsOf(tx: Tx, scope: Scope): Promise<Limits> {
	const plan = await tx.wcPlan.findUnique({ where: scope });
	return parseLimits(plan?.limits);
}

/// Stores `plan` (no plan: `planKey` and `limits` null) from a contract
/// issued at `issuedAt` (seconds), unless the stored plan was written later.
/// The suspension is left to the events. A change writes an audit event with
/// `data`.
export async function setPlan(
	tx: Tx,
	scope: Scope,
	plan: Plan | null,
	issuedAt: number,
	data: Record<string, unknown>
) {
	const found = await tx.wcPlan.findUnique({ where: scope });
	if (found && issuedAt * 1000 <= found.updatedAt.getTime()) return;
	const planKey = plan?.key ?? null;
	// MySQL reorders the keys of a JSON object: compare parsed.
	const limits = (value: unknown) =>
		value === null ? null : JSON.stringify(parseLimits(value));
	if (
		(found?.planKey ?? null) === planKey &&
		limits(found?.limits ?? null) === limits(plan?.limits ?? null)
	) {
		return;
	}
	const values = {
		planKey,
		limits: plan ? plan.limits : Prisma.DbNull,
	};
	if (found) {
		await tx.wcPlan.update({ where: scope, data: values });
	} else {
		await tx.wcPlan.create({ data: { ...scope, ...values } });
	}
	const org = 'orgId' in scope;
	await record(tx, {
		orgId: org ? scope.orgId : null,
		actorUserId: null,
		action: org ? 'org.plan.update' : 'user.plan.update',
		targetType: org ? 'org' : 'user',
		targetId: org ? scope.orgId : scope.userId,
		data: { planKey, limits: plan?.limits ?? null, ...data },
	});
}
