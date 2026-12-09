import { FastifyInstance } from 'fastify';
import { requireUser } from 'services/AuthService';
import { range } from 'services/BreachService';

export default (fastify: FastifyInstance) => {
	// Only the 5-character prefix of the SHA-1 reaches the server (k-anonymity).
	fastify.get<{ Params: { prefix: string } }>(
		'/api/v1/breach/range/:prefix',
		{
			schema: {
				params: {
					type: 'object',
					properties: {
						prefix: { type: 'string', pattern: '^[0-9A-Fa-f]{5}$' },
					},
					required: ['prefix'],
				},
			},
			config: {
				rateLimit: {
					max: 600,
					timeWindow: '1 minute',
					// Per user, so two users behind one address do not share a
					// limit; anonymous requests (rejected below) fall back to the IP.
					keyGenerator: async (request) =>
						requireUser(request).catch(() => request.ip),
				},
			},
		},
		async (request, reply) => {
			await requireUser(request);
			const body = await range(request.params.prefix);
			return reply
				.header('Cache-Control', 'private, max-age=86400')
				.type('text/plain; charset=utf-8')
				.send(body);
		}
	);
};
