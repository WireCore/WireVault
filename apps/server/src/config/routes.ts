import { FastifyInstance } from 'fastify';
import breachRoutes from 'routes/breach.route';

// `hide` is read by @fastify/swagger, which is not installed (yet); the route
// already carries the flag for when the API documentation arrives.
declare module 'fastify' {
	interface FastifySchema {
		hide?: boolean;
	}
}

export default (fastify: FastifyInstance) => {
	// For the probes in Kubernetes: answers as soon as the server accepts
	// requests. Does not appear in the API documentation.
	fastify.get('/health', { schema: { hide: true } }, async () => ({
		status: 'ok',
	}));

	breachRoutes(fastify);
};
