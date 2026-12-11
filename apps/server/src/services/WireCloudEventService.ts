import prisma from 'database';
import { app } from 'index';
import { ROLE_KEYS, parseLimits, type Plan } from 'lib/wirecloud';
import { record } from 'services/AuditService';
import { departTeams } from 'services/TeamService';
import { lockOrg } from 'services/VaultService';
import { setPlan } from 'services/WireCloudPlanService';
import {
	addToTeam,
	alignRole,
	ensureTeam,
	removeFromTeam,
	revokeMembership,
	type Source,
	wakeMembership,
} from 'services/WireCloudSyncService';
import { Prisma } from '../generated/prisma/client';

/// Events from WireCloud (VERTRAG.md 7): they take access, never data.
/// Memberships and teams become dormant, wraps and grants stay, keys become
/// stale; the account and the organisation stay. Delivery is at least once
/// and in order, so an event whose `id` was seen, or whose `sequence` is not
/// above the last one of its scope, is skipped. Each event runs in its own
/// transaction: a failure leaves the earlier ones applied, and the retried
/// batch skips them.

type Tx = Prisma.TransactionClient;

export type WireCloudEvent = {
	id: string;
	type: string;
	sequence: number;
	at?: string;
	company?: string;
	account?: string;
	team?: string;
	team_name?: string;
	role?: string;
	/// Only `membership.snapshot`.
	memberships?: unknown[];
	companies?: unknown[];
	private_accounts?: unknown[];
};

export type EventResult = {
	applied: number;
	/// Seen before, superseded, or its target is unknown here.
	ignored: number;
	/// Unknown type, missing field or unknown role: acknowledged, never
	/// applied, otherwise WireCloud would deliver it forever.
	rejected: number;
};

/// Rows of a snapshot (memberships, companies) at most.
const MAX_SNAPSHOT = 200_000;

const isRole = (value: unknown) =>
	(ROLE_KEYS as readonly unknown[]).includes(value);
const isText = (value: unknown, max = 191) =>
	typeof value === 'string' && value.length > 0 && value.length <= max;
const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/// How long before an `org.suspended` a `membership.revoked` (by their
/// `at`) belongs to the same end of a booking.
const BOOKING_END_MS = 60_000;

/// The event's `at`, unless missing or not a time.
function atOf(event: WireCloudEvent) {
	const at = new Date(event.at ?? NaN);
	return Number.isNaN(at.getTime()) ? undefined : at;
}

/// The scope of a well-formed event's sequence.
function scopeOf(event: WireCloudEvent) {
	switch (event.type) {
		case 'membership.snapshot':
			return 'snapshot';
		case 'account.suspended':
		case 'account.deleted':
			return `account:${event.account}`;
		case 'org.suspended':
		case 'org.resumed':
			return event.company
				? `company:${event.company}`
				: `account:${event.account}`;
		default:
			return `company:${event.company}`;
	}
}

/// Checks every field (the route only checks the envelope): whatever is
/// wrong counts as `rejected`, never as a 400 for the whole batch, which
/// WireCloud would deliver forever.
function wellFormed(event: Record<string, unknown>): boolean {
	const { company, account, team } = event;
	if (
		!isText(event.type, 48) ||
		!Number.isSafeInteger(event.sequence) ||
		(event.sequence as number) < 0 ||
		(event.at !== undefined && !isText(event.at, 64))
	) {
		return false;
	}
	switch (event.type) {
		case 'membership.revoked':
			return isText(company) && isText(account);
		case 'membership.role_changed':
			return isText(company) && isText(account) && isRole(event.role);
		case 'team.deleted':
			return isText(company) && isText(team);
		case 'team.member_added':
			return (
				isText(company) &&
				isText(account) &&
				isText(team) &&
				isText(event.team_name, 255)
			);
		case 'team.member_removed':
			return isText(company) && isText(account) && isText(team);
		case 'org.deleted':
			return isText(company);
		case 'account.suspended':
		case 'account.deleted':
			return isText(account);
		case 'org.suspended':
		case 'org.resumed':
			// Exactly one of the two, as `scopeOf` and `apply` read it.
			return (
				(company === undefined) !== (account === undefined) &&
				isText(company ?? account)
			);
		case 'membership.snapshot':
			// One bad row rejects the whole snapshot: better change nothing
			// than make the wrong people dormant.
			return (
				Array.isArray(event.memberships) &&
				event.memberships.length <= MAX_SNAPSHOT &&
				event.memberships.every(
					(m) =>
						isObject(m) &&
						isText(m.company) &&
						isText(m.account) &&
						isRole(m.role)
				) &&
				(event.companies === undefined ||
					(Array.isArray(event.companies) &&
						event.companies.length <= MAX_SNAPSHOT &&
						event.companies.every(
							(c) =>
								isObject(c) &&
								isText(c.company) &&
								// Absent like in the sign-in contract: no plan.
								(c.plan == null ||
									(isObject(c.plan) &&
										isText(c.plan.key, 64)))
						)))
			);
		default:
			return false;
	}
}

/// The local id behind a WireCloud id; a ref to a deleted row is dropped.
async function localOf(
	tx: Tx,
	issuer: string,
	entityType: 'user' | 'org' | 'team',
	externalId: string
) {
	const ref = await tx.externalRef.findUnique({
		where: {
			entityType_issuer_externalId: { entityType, issuer, externalId },
		},
	});
	if (!ref) return undefined;
	const where = { where: { id: ref.localId } };
	const exists =
		entityType === 'user'
			? await tx.user.count(where)
			: entityType === 'org'
				? await tx.organization.count(where)
				: await tx.team.count(where);
	if (exists) return ref.localId;
	await tx.externalRef.delete({ where: { id: ref.id } });
	return undefined;
}

/// The membership of `account` in `company`, under the org lock; undefined
/// when either is unknown here, null when there is no membership.
async function membershipOf(
	tx: Tx,
	issuer: string,
	company: string,
	account: string
) {
	const orgId = await localOf(tx, issuer, 'org', company);
	const userId = await localOf(tx, issuer, 'user', account);
	if (!orgId || !userId) return undefined;
	await lockOrg(tx, orgId);
	return tx.member.findUnique({
		where: { organizationId_userId: { organizationId: orgId, userId } },
	});
}

/// Applies a well-formed event; false when its target is unknown here.
async function apply(
	tx: Tx,
	issuer: string,
	event: WireCloudEvent
): Promise<boolean> {
	const source: Source = { eventId: event.id };
	const data = { source: 'wirecloud', eventId: event.id };
	switch (event.type) {
		case 'membership.revoked': {
			const member = await membershipOf(
				tx,
				issuer,
				event.company!,
				event.account!
			);
			if (member === undefined) return false;
			if (member) {
				await revokeMembership(tx, member, {
					...source,
					at: atOf(event),
				});
			}
			return true;
		}
		case 'membership.role_changed': {
			const member = await membershipOf(
				tx,
				issuer,
				event.company!,
				event.account!
			);
			if (member === undefined) return false;
			// A dormant one gets its role when a sign-in wakes it.
			if (member && !member.dormantAt) {
				await alignRole(tx, member, event.role!, source);
			}
			return true;
		}
		case 'team.member_added': {
			const member = await membershipOf(
				tx,
				issuer,
				event.company!,
				event.account!
			);
			if (member === undefined) return false;
			// Only an active membership; a missing one comes with a sign-in.
			if (!member || member.dormantAt) return true;
			const team = await ensureTeam(
				tx,
				issuer,
				member.organizationId,
				{ id: event.team!, name: event.team_name! },
				source
			);
			await addToTeam(tx, team, member, source);
			return true;
		}
		case 'team.member_removed': {
			const member = await membershipOf(
				tx,
				issuer,
				event.company!,
				event.account!
			);
			const teamId = await localOf(tx, issuer, 'team', event.team!);
			if (member === undefined || !teamId) return false;
			const team = await tx.team.findUniqueOrThrow({
				where: { id: teamId },
			});
			if (member && team.organizationId === member.organizationId) {
				await removeFromTeam(tx, team, member, source);
			}
			return true;
		}
		case 'team.deleted': {
			const orgId = await localOf(tx, issuer, 'org', event.company!);
			const teamId = await localOf(tx, issuer, 'team', event.team!);
			if (!orgId || !teamId) return false;
			await lockOrg(tx, orgId);
			const team = await tx.team.findUniqueOrThrow({
				where: { id: teamId },
				include: { members: { select: { userId: true } } },
			});
			if (team.organizationId !== orgId || team.dormantAt) return true;
			await tx.team.update({
				where: { id: teamId },
				data: { dormantAt: new Date() },
			});
			const members = await tx.member.findMany({
				where: {
					organizationId: orgId,
					userId: { in: team.members.map((m) => m.userId) },
				},
			});
			for (const member of members) {
				await departTeams(tx, member, [teamId]);
			}
			await record(tx, {
				orgId,
				actorUserId: null,
				action: 'team.dormant',
				targetType: 'team',
				targetId: teamId,
				data: { teamId, ...data },
			});
			return true;
		}
		case 'org.deleted': {
			const orgId = await localOf(tx, issuer, 'org', event.company!);
			if (!orgId) return false;
			await lockOrg(tx, orgId);
			const members = await tx.member.findMany({
				where: { organizationId: orgId, dormantAt: null },
			});
			for (const member of members) {
				await revokeMembership(tx, member, source);
			}
			return true;
		}
		case 'account.suspended':
		case 'account.deleted': {
			// The account itself stays, also when deleted at WireCloud.
			const userId = await localOf(tx, issuer, 'user', event.account!);
			if (!userId) return false;
			const managed = await tx.externalRef.findMany({
				where: { entityType: 'org', issuer },
				select: { localId: true },
			});
			const members = await tx.member.findMany({
				where: {
					userId,
					dormantAt: null,
					organizationId: { in: managed.map((r) => r.localId) },
				},
				orderBy: { organizationId: 'asc' },
			});
			for (const member of members) {
				await lockOrg(tx, member.organizationId);
				await revokeMembership(tx, member, source);
			}
			const { count } = await tx.session.deleteMany({
				where: { userId },
			});
			if (count) {
				await record(tx, {
					orgId: null,
					actorUserId: null,
					action: 'session.revoke',
					targetType: 'user',
					targetId: userId,
					data: { count, ...data },
				});
			}
			return true;
		}
		case 'org.suspended':
		case 'org.resumed': {
			const org = !!event.company;
			const localId = org
				? await localOf(tx, issuer, 'org', event.company!)
				: await localOf(tx, issuer, 'user', event.account!);
			if (!localId) return false;
			const scope = org ? { orgId: localId } : { userId: localId };
			// lockOrg → WcPlan, as a sign-in.
			if (org) await lockOrg(tx, localId);
			const suspend = event.type === 'org.suspended';
			const found = await tx.wcPlan.findUnique({ where: scope });
			if (!!found?.suspendedAt === suspend) return true;
			const suspendedAt = suspend ? new Date() : null;
			await tx.wcPlan.upsert({
				where: scope,
				create: { ...scope, suspendedAt },
				update: { suspendedAt },
			});
			let ended: { sessionsEnded: number } | undefined;
			if (org && !suspend) {
				// Removals while the booking had ended never arrived: the next
				// sign-in brings a fresh contract.
				const { count } = await tx.session.deleteMany({
					where: {
						user: {
							serviceOrgId: null,
							memberships: {
								some: {
									organizationId: localId,
									dormantAt: null,
								},
							},
						},
					},
				});
				ended = { sessionsEnded: count };
			}
			await record(tx, {
				orgId: org ? localId : null,
				actorUserId: null,
				action: org
					? suspend
						? 'org.suspend'
						: 'org.resume'
					: suspend
						? 'account.suspend'
						: 'account.resume',
				targetType: org ? 'org' : 'user',
				targetId: localId,
				data: { ...data, ...ended },
			});
			const at = atOf(event);
			if (org && suspend && at) {
				// The end of a booking: WireCloud revoked everyone who lost
				// access just before. They stay, read-only.
				const revoked = await tx.member.findMany({
					where: {
						organizationId: localId,
						dormantAt: { not: null },
						revokedAt: {
							gte: new Date(at.getTime() - BOOKING_END_MS),
							lte: at,
						},
					},
				});
				for (const member of revoked) {
					const dormant = await tx.auditEvent.findFirst({
						where: {
							orgId: localId,
							action: 'member.dormant',
							targetId: member.id,
						},
						orderBy: { createdAt: 'desc' },
					});
					const revokedBy = (dormant?.data as { eventId?: string })
						?.eventId;
					await wakeMembership(tx, member, {
						eventId: event.id,
						revokedBy,
					});
				}
			}
			return true;
		}
		case 'membership.snapshot':
			await applySnapshot(tx, issuer, event, source);
			return true;
	}
	return false;
}

/// The target state of all memberships in the companies that book this
/// instance. In every managed organisation that is not suspended, an active
/// membership the snapshot does not list becomes dormant (never a service
/// account), a listed one gets its role. Nobody is created or woken: that
/// comes with a sign-in. `companies[].plan` sets the plans;
/// `private_accounts` changes nothing.
async function applySnapshot(
	tx: Tx,
	issuer: string,
	event: WireCloudEvent,
	source: Source
) {
	const issuedAt =
		Math.floor(Date.parse(event.at ?? '') / 1000) ||
		Math.floor(Date.now() / 1000);
	const refs = await tx.externalRef.findMany({
		where: { entityType: 'org', issuer },
		select: { localId: true, externalId: true },
	});
	const existing = new Set(
		(
			await tx.organization.findMany({
				where: { id: { in: refs.map((r) => r.localId) } },
				select: { id: true },
			})
		).map((o) => o.id)
	);
	const orgOf = new Map(
		refs
			.filter((r) => existing.has(r.localId))
			.map((r) => [r.externalId, r.localId])
	);
	const companyOf = new Map([...orgOf].map(([c, orgId]) => [orgId, c]));
	// Every managed org first, sorted, as a sign-in does (lock, then plan):
	// otherwise the two could deadlock on the org lock and the plan row.
	for (const orgId of [...companyOf.keys()].sort()) await lockOrg(tx, orgId);

	for (const entry of (event.companies ?? []) as {
		company: string;
		plan?: { key: string; limits?: unknown } | null;
	}[]) {
		const orgId = orgOf.get(entry.company);
		if (!orgId) continue;
		const plan: Plan | null = entry.plan
			? {
					key: entry.plan.key,
					limits: parseLimits(entry.plan.limits),
				}
			: null;
		await setPlan(tx, { orgId }, plan, issuedAt, {
			source: 'wirecloud',
			eventId: event.id,
		});
	}

	const suspended = new Set(
		(
			await tx.wcPlan.findMany({
				where: {
					orgId: { in: [...companyOf.keys()] },
					suspendedAt: { not: null },
				},
				select: { orgId: true },
			})
		).map((p) => p.orgId)
	);
	const orgIds = [...companyOf.keys()].filter(
		(orgId) => !suspended.has(orgId)
	);

	const wanted = new Map(
		(
			event.memberships as {
				company: string;
				account: string;
				role: string;
			}[]
		).map((m) => [`${m.company}\n${m.account}`, m.role])
	);
	const subOf = new Map(
		(
			await tx.externalRef.findMany({
				where: { entityType: 'user', issuer },
				select: { localId: true, externalId: true },
			})
		).map((r) => [r.localId, r.externalId])
	);
	const members = await tx.member.findMany({
		where: {
			organizationId: { in: orgIds },
			dormantAt: null,
			user: { serviceOrgId: null },
		},
	});
	for (const member of members) {
		const sub = subOf.get(member.userId);
		const role =
			sub &&
			wanted.get(`${companyOf.get(member.organizationId)}\n${sub}`);
		if (role) await alignRole(tx, member, role, source);
		else await revokeMembership(tx, member, source);
	}
}

/// Applies `events` in the order delivered, each in its own transaction.
export async function applyEvents(
	events: Record<string, unknown>[],
	issuer: string
): Promise<EventResult> {
	const result: EventResult = { applied: 0, ignored: 0, rejected: 0 };
	for (const raw of events) {
		// Without a usable id it cannot be remembered.
		if (!isText(raw.id)) {
			result.rejected++;
			continue;
		}
		const event = raw as WireCloudEvent;
		const outcome = await prisma.$transaction(
			async (tx): Promise<keyof EventResult> => {
				if (await tx.wcEvent.findUnique({ where: { id: event.id } })) {
					return 'ignored';
				}
				const valid = wellFormed(raw);
				const scope = scopeOf(event);
				const sequence = valid ? BigInt(event.sequence) : 0n;
				const last =
					valid &&
					(await tx.wcSequence.findUnique({ where: { scope } }));
				if (last && sequence <= last.sequence) return 'ignored';
				// First, so that a concurrent delivery of the same event waits
				// on this row and then fails.
				await tx.wcEvent.create({ data: { id: event.id } });
				if (!valid) {
					app.log.warn(
						{
							code: 'WC-EV',
							eventId: event.id,
							type: String(raw.type).slice(0, 48),
						},
						'WireCloud event rejected: unknown type, a missing or malformed field, or an unknown role (in a snapshot: in any row)'
					);
					return 'rejected';
				}
				await tx.wcSequence.upsert({
					where: { scope },
					create: { scope, sequence },
					update: { sequence },
				});
				return (await apply(tx, issuer, event)) ? 'applied' : 'ignored';
			},
			{ timeout: 600_000 }
		);
		// `outcome` is one of the three keys of `result`.
		// eslint-disable-next-line security/detect-object-injection
		result[outcome]++;
	}
	return result;
}
