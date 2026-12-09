import { FastifyInstance } from 'fastify';
import { requireUnlockedUser } from 'services/AuthService';
import { sync } from 'services/SyncService';

export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/sync', async (request) =>
		sync(await requireUnlockedUser(request))
	);
};
