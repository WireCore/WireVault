import { FastifyInstance } from 'fastify';
import { requireUnlockedUser } from 'services/AuthService';
import { remove } from 'services/FolderService';
import { parseIfMatch } from 'utils/revision';
import { idParams } from 'utils/schemas';

export default (fastify: FastifyInstance) => {
	// Personal folders from before a vault had its tree: clients convert them,
	// then delete them.
	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/folders/:id',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			await remove(userId, request.params.id, revision);
			return reply.status(204).send();
		}
	);
};
