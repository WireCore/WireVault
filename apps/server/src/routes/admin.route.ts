import { FastifyInstance } from 'fastify';
import prisma from 'database';
import { requireAdmin } from 'services/AuthService';
import { create } from 'services/InviteService';
import { createLink } from 'services/PasswordResetService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// Everything here is for the instance admin.
export default (fastify: FastifyInstance) => {
	// `hasKeys` follows with the key tables.
	fastify.get('/api/v1/admin/users', async (request) => {
		await requireAdmin(request);
		return prisma.user.findMany({
			select: {
				id: true,
				email: true,
				name: true,
				instanceRole: true,
				emailVerified: true,
				createdAt: true,
			},
			orderBy: { createdAt: 'asc' },
		});
	});

	fastify.post<{ Body: { email?: string } }>(
		'/api/v1/admin/invites',
		{
			schema: {
				body: {
					type: 'object',
					properties: {
						email: {
							type: 'string',
							format: 'email',
							maxLength: 255,
						},
					},
					additionalProperties: false,
				},
			},
		},
		async (request, reply) => {
			const admin = await requireAdmin(request);
			return reply
				.status(201)
				.send(await create(admin, request.body?.email));
		}
	);

	// Open invitations only; the token is never part of the answer.
	fastify.get('/api/v1/admin/invites', async (request) => {
		await requireAdmin(request);
		return prisma.instanceInvite.findMany({
			where: { usedAt: null, expiresAt: { gt: new Date() } },
			select: {
				id: true,
				email: true,
				createdById: true,
				createdAt: true,
				expiresAt: true,
			},
			orderBy: { createdAt: 'desc' },
		});
	});

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/admin/invites/:id',
		async (request, reply) => {
			await requireAdmin(request);
			const { count } = await prisma.instanceInvite.deleteMany({
				where: { id: request.params.id, usedAt: null },
			});
			if (count !== 1) throw new HttpError(404, ErrorCodes.NOT_FOUND);
			return reply.status(204).send();
		}
	);

	// Resets the login password only; the master password stays as it is.
	fastify.post<{ Params: { id: string } }>(
		'/api/v1/admin/users/:id/password-reset',
		async (request) => {
			await requireAdmin(request);
			return createLink(request.params.id);
		}
	);
};
