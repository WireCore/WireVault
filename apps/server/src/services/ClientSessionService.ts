import type { FastifyRequest } from 'fastify';
import { makeSignature } from 'better-auth/crypto';
import prisma from 'database';
import { auth } from 'lib/auth';
import { clientAgent, type ClientKind } from 'lib/clientSession';
import { record } from 'services/AuditService';

/// At most this many sessions of one kind per account; a new one ends the
/// oldest of its kind.
const MAX_SESSIONS = 10;

/// A new session of the user for the browser extension, the desktop app or
/// the CLI, used as bearer token on /api/v1. The token (in the signed form the
/// `bearer` plugin accepts) is in this answer only; the user id binds the
/// client's master password unlock to the account (`getSession` refuses
/// bearer tokens).
export async function createClientSession(
	userId: string,
	request: FastifyRequest,
	kind: ClientKind
) {
	const ctx = await auth.$context;
	const agent = clientAgent(kind);
	const browser = request.headers['user-agent'];
	const created = await ctx.internalAdapter.createSession(userId, false, {
		userAgent: browser ? `${agent}; ${browser}` : agent,
		ipAddress: request.ip,
	});
	// better-auth creates the session outside this transaction: if the
	// transaction fails, the session goes too, so no token nobody got lives on.
	await prisma
		.$transaction(async (tx) => {
			// Parallel connects of one account trim one after the other.
			await tx.$queryRaw`SELECT id FROM User WHERE id = ${userId} FOR UPDATE`;
			const older = await tx.session.findMany({
				where: {
					userId,
					id: { not: created.id },
					userAgent: { startsWith: agent },
				},
				orderBy: { createdAt: 'desc' },
				skip: MAX_SESSIONS - 1,
				select: { id: true },
			});
			if (older.length) {
				await tx.session.deleteMany({
					where: { id: { in: older.map((s) => s.id) } },
				});
			}
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: `session.${kind}.create`,
				targetType: 'session',
				targetId: created.id,
				data: { ended: older.length },
				request,
			});
		})
		.catch(async (error: unknown) => {
			// Failing too, it must not hide `error`.
			await prisma.session
				.deleteMany({ where: { id: created.id } })
				.catch(() => undefined);
			throw error;
		});
	return {
		token: `${created.token}.${await makeSignature(created.token, ctx.secret)}`,
		sessionId: created.id,
		userId,
	};
}
