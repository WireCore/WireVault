import { FastifyInstance } from 'fastify';
import { requireUnlockedUser } from 'services/AuthService';
import { create, remove, update } from 'services/FolderService';
import { parseIfMatch } from 'utils/revision';
import { id, idParams, sealed } from 'utils/schemas';
import { withEtag } from './vaults.route';

// `type: [..., 'null']` instead of anyOf: Ajv coerces during anyOf.
const parentId = { ...id, type: ['string', 'null'] };

export default (fastify: FastifyInstance) => {
	fastify.post<{
		Body: { id: string; parentId?: string | null; name: string };
	}>(
		'/api/v1/folders',
		{
			schema: {
				body: {
					type: 'object',
					required: ['id', 'name'],
					additionalProperties: false,
					properties: { id, parentId, name: sealed(4096) },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await create(userId, request.body);
			return withEtag(reply, 1).status(201).send({ revision: 1 });
		}
	);

	fastify.put<{
		Params: { id: string };
		Body: { parentId?: string | null; name: string };
	}>(
		'/api/v1/folders/:id',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['name'],
					additionalProperties: false,
					properties: { parentId, name: sealed(4096) },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			const result = await update(
				userId,
				request.params.id,
				revision,
				request.body
			);
			return withEtag(reply, result.revision).send(result);
		}
	);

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
