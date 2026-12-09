import { FastifyInstance } from 'fastify';
import { describe } from 'services/InstanceService';

export default (fastify: FastifyInstance) => {
	// Public: the sign-in page needs to know whether to offer registration.
	fastify.get('/api/v1/instance', async () => describe());
};
