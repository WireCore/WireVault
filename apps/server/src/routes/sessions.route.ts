import { FastifyInstance } from 'fastify';
import prisma from 'database';
import { isClientSession } from 'lib/clientSession';
import { record } from 'services/AuditService';
import { requireUnlockedUser, session, signedIn } from 'services/AuthService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// The user's own sessions. better-auth's `list-sessions` is not used: it
/// returns the session tokens to the browser.
export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/sessions', async (request) => {
		const userId = await requireUnlockedUser(request);
		const currentId = (await session(request)).session.id;
		const rows = await prisma.session.findMany({
			where: { userId, expiresAt: { gt: new Date() } },
			orderBy: { createdAt: 'desc' },
		});
		return rows.map((row) => ({
			id: row.id,
			createdAt: row.createdAt,
			lastActiveAt: row.updatedAt,
			ipAddress: row.ipAddress,
			userAgent: row.userAgent,
			current: row.id === currentId,
		}));
	});

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/sessions/:id',
		{
			schema: {
				params: {
					type: 'object',
					required: ['id'],
					properties: { id: { type: 'string', maxLength: 64 } },
				},
			},
		},
		async (request, reply) => {
			const { id } = request.params;
			const current = await signedIn(request);
			// The extension and the desktop app disconnect by ending their
			// own session, which needs no possession proof and no second
			// factor (an account under `require-2fa` without one could not
			// disconnect); the web app signs out instead.
			const ownClient =
				id === current.session.id && isClientSession(current.session);
			const userId = ownClient
				? current.user.id
				: await requireUnlockedUser(request);
			if (!ownClient && id === current.session.id) {
				throw new HttpError(400, ErrorCodes.SESSION_CURRENT);
			}
			await prisma.$transaction(async (tx) => {
				const { count } = await tx.session.deleteMany({
					where: { id, userId },
				});
				if (count === 0) {
					throw new HttpError(404, ErrorCodes.SESSION_NOT_FOUND);
				}
				await record(tx, {
					orgId: null,
					actorUserId: userId,
					action: 'session.revoke',
					targetType: 'session',
					targetId: id,
					data: { count },
					request,
				});
			});
			return reply.status(204).send();
		}
	);

	fastify.delete('/api/v1/sessions', async (request, reply) => {
		const userId = await requireUnlockedUser(request);
		const currentId = (await session(request)).session.id;
		await prisma.$transaction(async (tx) => {
			// Expired sessions are signed out already: they do not count.
			const { count } = await tx.session.deleteMany({
				where: {
					userId,
					id: { not: currentId },
					expiresAt: { gt: new Date() },
				},
			});
			await record(tx, {
				orgId: null,
				actorUserId: userId,
				action: 'session.revoke',
				targetType: 'user',
				targetId: userId,
				data: { count },
				request,
			});
		});
		return reply.status(204).send();
	});
};
