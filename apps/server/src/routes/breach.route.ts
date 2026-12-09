import { FastifyInstance } from 'fastify';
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
			config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
		},
		async (request, reply) => {
			const body = await range(request.params.prefix);
			return reply
				.header('Cache-Control', 'private, max-age=86400')
				.type('text/plain; charset=utf-8')
				.send(body);
		}
	);
};
