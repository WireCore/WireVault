import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireUnlockedUser } from 'services/AuthService';
import { fulfil, listForUser } from 'services/KeyRequestService';
import { wrapped } from 'utils/schemas';

/// The key wraps the server asks of a client (only the server creates
/// requests). The client fulfils what it can without a click.
export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/key-requests', async (request) =>
		listForUser(await requireUnlockedUser(request))
	);

	fastify.post<{
		Params: { id: string };
		Body: { envelope: string; orgKeyId?: number };
	}>(
		'/api/v1/key-requests/:id',
		{
			schema: {
				params: {
					type: 'object',
					required: ['id'],
					properties: { id: { type: 'string', maxLength: 64 } },
				},
				body: {
					type: 'object',
					required: ['envelope'],
					additionalProperties: false,
					properties: {
						envelope: wrapped,
						// For wraps to the org key: the org key id used.
						orgKeyId: { type: 'integer', minimum: 1 },
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			// The audit events of the fulfilment carry address and user agent.
			await authRequest.run(request, () =>
				fulfil(
					userId,
					request.params.id,
					request.body.envelope,
					request.body.orgKeyId
				)
			);
			return reply.status(204).send();
		}
	);
};
