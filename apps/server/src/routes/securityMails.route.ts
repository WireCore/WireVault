import { FastifyInstance } from 'fastify';
import prisma from 'database';
import { record } from 'services/AuditService';
import { requireFreshUser, requireUser } from 'services/AuthService';
import {
	getSettings,
	noteExport,
	setSettings,
} from 'services/SecurityMailService';

export default (fastify: FastifyInstance) => {
	/// A client reports that it exported data (no content). Mails the owner
	/// unless switched off; the answer never waits for the mail.
	fastify.post(
		'/api/v1/audit/export',
		{ config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
		async (request, reply) => {
			const userId = await requireUser(request);
			await prisma.$transaction((tx) =>
				record(tx, {
					orgId: null,
					actorUserId: userId,
					action: 'user.export',
					request,
				})
			);
			void noteExport(userId);
			return reply.status(204).send();
		}
	);

	fastify.get('/api/v1/account/security-mails', async (request) =>
		getSettings(await requireUser(request))
	);

	fastify.put<{ Body: { newDevice?: boolean; export?: boolean } }>(
		'/api/v1/account/security-mails',
		{
			schema: {
				body: {
					type: 'object',
					additionalProperties: false,
					properties: {
						newDevice: { type: 'boolean' },
						export: { type: 'boolean' },
					},
				},
			},
		},
		async (request) => {
			// Switching a warning off is what a session thief would do first:
			// only a fresh sign-in (403 A-RA); switching on needs none.
			const off = Object.values(request.body).includes(false);
			const userId = await (off ? requireFreshUser : requireUser)(
				request
			);
			return setSettings(userId, request.body);
		}
	);
};
