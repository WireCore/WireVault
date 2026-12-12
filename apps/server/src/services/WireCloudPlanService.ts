import { isWireCloud } from 'globals';
import { parseLimits, type Limits, type Plan } from 'lib/wirecloud';
import { record } from 'services/AuditService';
import { lockUserKey } from 'services/KeyService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { Prisma } from '../generated/prisma/client';

type Tx = Prisma.TransactionClient;
/// A `WcPlan` row belongs to exactly one of an organisation and an account.
export type Scope = { orgId: string } | { userId: string };

/// The plan a vault counts against: its organisation, or for a private vault
/// its owner.
export const scopeOf = (vault: {
	ownerOrgId: string | null;
	ownerUserId: string | null;
}): Scope =>
	vault.ownerOrgId
		? { orgId: vault.ownerOrgId }
		: { userId: vault.ownerUserId! };

/// How many days an organisation WireCloud suspended stays readable; then
/// `expireReadOnly` makes its members dormant.
export const READ_ONLY_DAYS = 30;
const READ_ONLY_MS = READ_ONLY_DAYS * 86_400_000;

/// Until when an organisation suspended at `suspendedAt` stays readable.
export const readOnlyUntil = (suspendedAt: Date) =>
	new Date(suspendedAt.getTime() + READ_ONLY_MS);

/// A suspension at or before this time has run out (exactly 30 days too).
export const readOnlyCutoff = (now = new Date()) =>
	new Date(now.getTime() - READ_ONLY_MS);

/// `wirecloud` mode: memberships whose organisation's read-only time has not
/// run out, for a `Member` filter; elsewhere no filter. (`not: null` keeps
/// the negation true for a plan that is not suspended.)
export const notExpired = (): Prisma.MemberWhereInput =>
	isWireCloud()
		? {
				NOT: {
					organization: {
						wcPlan: {
							is: {
								suspendedAt: {
									not: null,
									lte: readOnlyCutoff(),
								},
							},
						},
					},
				},
			}
		: {};

/// 403 WC-END while the organisation's read-only time has run out and
/// `expireReadOnly` has not made its members dormant yet. Only in
/// `wirecloud` mode.
export async function assertNotExpired(tx: Tx, orgId: string) {
	if (!isWireCloud()) return;
	const expired = await tx.wcPlan.count({
		where: { orgId, suspendedAt: { lte: readOnlyCutoff() } },
	});
	if (expired) throw new HttpError(403, ErrorCodes.WIRECLOUD_ENDED);
}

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

/// 409 WC-SUS while WireCloud has suspended the organisation or the private
/// area: they stay readable. Only in `wirecloud` mode; elsewhere it touches
/// no database. A private area has no org lock: it first locks the account
/// key row (`lockUserKey`), so that parallel writes `assertLimit` counts wait
/// for each other; call it before any other read of the transaction, which
/// would fix the snapshot the counts see.
export async function assertWritable(tx: Tx, scope: Scope) {
	if (!isWireCloud()) return;
	if ('userId' in scope) await lockUserKey(tx, scope.userId, false);
	const plan = await tx.wcPlan.findUnique({
		where: scope,
		select: { suspendedAt: true },
	});
	if (plan?.suspendedAt) {
		throw new HttpError(409, ErrorCodes.WIRECLOUD_SUSPENDED, undefined, {
			details: { scope: 'orgId' in scope ? 'org' : 'private' },
		});
	}
}

/// 409 WC-LIM if `adding` more would pass the plan's limit: `vaults` counts
/// the vaults without data vaults, `items` the items outside the trash and
/// outside data vaults. Usage above a lowered limit stays, only growth is
/// refused. Only in `wirecloud` mode; elsewhere it touches no database. Call
/// it after `assertWritable`, under the org lock or the account key row.
export async function assertLimit(
	tx: Tx,
	scope: Scope,
	limit: 'vaults' | 'items',
	adding: number
) {
	if (!isWireCloud() || adding <= 0) return;
	const limits = await limitsOf(tx, scope);
	const max = limit === 'vaults' ? limits.vaults : limits.items;
	if (max === undefined) return;
	const owner =
		'orgId' in scope
			? { ownerOrgId: scope.orgId }
			: { ownerUserId: scope.userId };
	const used =
		limit === 'vaults'
			? await tx.vault.count({ where: { ...owner, dataFor: null } })
			: await tx.item.count({
					where: {
						deletedAt: null,
						vault: { ...owner, dataFor: null },
					},
				});
	if (used + adding > max) {
		throw new HttpError(409, ErrorCodes.WIRECLOUD_LIMIT, undefined, {
			details: { limit, max },
		});
	}
}
