import { FastifyInstance } from 'fastify';
import prisma from 'database';
import { requireFreshUser } from 'services/AuthService';
import { createClientSession } from 'services/ClientSessionService';

/// Connecting the browser extension (phase 3): the web app's page
/// `/connect-extension` asks for the extension's own session and hands the
/// token over to it, with the account's name and e-mail for the popup (its
/// token cannot ask /api/auth).
export default (fastify: FastifyInstance) => {
	fastify.post(
		'/api/v1/extension/sessions',
		{ config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			const session = await createClientSession(
				userId,
				request,
				'extension'
			);
			const user = await prisma.user.findUniqueOrThrow({
				where: { id: userId },
				select: { name: true, email: true },
			});
			return reply.status(201).send({ ...session, ...user });
		}
	);
};
