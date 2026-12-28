import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyRequest } from 'fastify';
import type { Prisma } from '../generated/prisma/client';
import { enqueue } from 'services/WebhookService';

type Tx = Prisma.TransactionClient;
type From = Pick<FastifyRequest, 'ip' | 'headers'>;

export type AuditAction =
	| 'org.create'
	| 'org.delete'
	| 'org.keys.create'
	| 'org.policy.update'
	| 'org.update'
	| 'org.plan.update'
	| 'org.suspend'
	| 'org.resume'
	| 'member.invite'
	| 'member.invite.cancel'
	| 'member.join'
	| 'member.role.update'
	| 'member.role.revert'
	| 'member.remove'
	| 'member.leave'
	| 'member.dormant'
	| 'member.wake'
	| 'member.key.create'
	| 'member.recovery.wrap'
	| 'member.recovery.request'
	| 'member.recovery.approve'
	| 'member.recovery.reject'
	| 'member.recovery.cancel'
	| 'member.key.rotate'
	| 'user.key.pending'
	| 'user.key.pending.cancel'
	| 'user.key.rotate'
	| 'user.key.restore'
	| 'user.export'
	| 'user.key.sealed.delete'
	| 'user.plan.update'
	| 'account.suspend'
	| 'account.resume'
	| 'seat.refusal.create'
	| 'seat.refusal.delete'
	| 'wirecloud.ref.drop'
	| 'orgkey.grant'
	| 'orgkey.revoke'
	| 'orgkey.rotate'
	| 'vault.create'
	| 'vault.delete'
	| 'vault.grant'
	| 'vault.grant.update'
	| 'vault.grant.revoke'
	| 'keyrequest.fulfill'
	| 'team.create'
	| 'team.update'
	| 'team.delete'
	| 'team.dormant'
	| 'team.member.add'
	| 'team.member.remove'
	| 'team.keys.create'
	| 'team.keys.drop'
	| 'teamkey.grant'
	| 'teamkey.rotate'
	| 'vault.rotate'
	| 'vault.folders.drop'
	| 'item.orgmeta.drop'
	| 'item.attachment.create'
	| 'item.attachment.delete'
	| 'item.grant.create'
	| 'item.grant.update'
	| 'item.grant.delete'
	| 'item.rotate'
	| 'item.move'
	| 'send.create'
	| 'send.open'
	| 'send.delete'
	| 'send.request.create'
	| 'send.request.submit'
	| 'send.request.ack'
	| 'send.request.delete'
	| 'vault.exposure.clear'
	| 'emergency.invite'
	| 'emergency.accept'
	| 'emergency.ready'
	| 'emergency.pin'
	| 'emergency.request'
	| 'emergency.reject'
	| 'emergency.grant'
	| 'emergency.revoke'
	| 'emergency.takeover'
	| 'provisioner.create'
	| 'provisioner.setup'
	| 'service_account.create'
	| 'service_account.delete'
	| 'service_account.token.create'
	| 'service_account.token.revoke'
	| 'session.revoke'
	| 'session.extension.create'
	| 'session.desktop.create'
	| 'session.cli.create'
	| 'session.mobile.create'
	| 'webhook.create'
	| 'webhook.update'
	| 'webhook.delete'
	| 'webhook.disable';

/// The Fastify request behind a better-auth call (set by `routes/auth.route.ts`),
/// so that the plugin's hooks can record where a change came from.
export const authRequest = new AsyncLocalStorage<From>();

// Wherever they turn up in `data`, these never reach the log.
const SECRET_FIELDS = new Set(['envelope', 'privateWrap', 'name']);

/// Writes one audit event with `tx`, the client of the change it describes,
/// so that both commit or neither does; the same goes for its rows in the
/// outbox of the SIEM webhooks.
export async function record(
	tx: Tx,
	event: {
		orgId: string | null;
		actorUserId: string | null;
		action: AuditAction;
		targetType?: string;
		targetId?: string;
		data?: Record<string, unknown>;
		request?: From;
	}
): Promise<void> {
	const { request, data, ...fields } = event;
	const userAgent = request?.headers['user-agent'];
	const created = await tx.auditEvent.create({
		data: {
			...fields,
			data:
				data &&
				(JSON.parse(
					JSON.stringify(data, (key, value: unknown) =>
						SECRET_FIELDS.has(key) ? undefined : value
					)
				) as Prisma.InputJsonObject),
			ip: request?.ip.slice(0, 64),
			userAgent:
				typeof userAgent === 'string'
					? userAgent.slice(0, 255)
					: undefined,
		},
	});
	await enqueue(tx, created);
}
