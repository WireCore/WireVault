import { FastifyInstance } from 'fastify';
import { requireFreshUser } from 'services/AuthService';
import { createClientSession } from 'services/ClientSessionService';

/// Connecting the browser extension (phase 3): the web app's page
/// `/connect-extension` asks for the extension's own session and hands the
/// token over to it.
export default (fastify: FastifyInstance) => {
	fastify.post(
		'/api/v1/extension/sessions',
		{ config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
		async (request, reply) =>
			reply
				.status(201)
				.send(
					await createClientSession(
						await requireFreshUser(request),
						request,
						'extension'
					)
				)
	);
};
