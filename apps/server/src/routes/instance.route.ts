import { FastifyInstance } from 'fastify';
import { describe } from 'services/InstanceService';
import { requireAdmin } from 'services/AuthService';
import { create } from 'services/InviteService';

export default (fastify: FastifyInstance) => {
	// Public: the sign-in page needs to know whether to offer registration.
	fastify.get('/api/v1/instance', async () => describe());

	// The admin creates an invitation, optionally for one address.
	fastify.post<{ Body: { email?: string } }>(
		'/api/v1/instance/invites',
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
};
