import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireUnlockedUser } from 'services/AuthService';
import { sync } from 'services/SyncService';

export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/sync', async (request) => {
		const userId = await requireUnlockedUser(request);
		// It may create the all-members team, with its audit event.
		return authRequest.run(request, () => sync(userId));
	});
};
