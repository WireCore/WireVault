import { FastifyInstance, FastifyReply } from 'fastify';
import { requireUnlockedUser } from 'services/AuthService';
import { create, remove, rename } from 'services/VaultService';
import { parseIfMatch } from 'utils/revision';
import { id, idParams, sealed, wrapped } from 'utils/schemas';

export const withEtag = (reply: FastifyReply, revision: number) =>
	reply.header('ETag', `"${revision}"`);

export default (fastify: FastifyInstance) => {
	fastify.post<{
		Body: {
			id: string;
			name: string;
			keyVersion: number;
			grant: { envelope: string };
		};
	}>(
		'/api/v1/vaults',
		{
			schema: {
				body: {
					type: 'object',
					required: ['id', 'name', 'keyVersion', 'grant'],
					additionalProperties: false,
					properties: {
						id,
						name: sealed(512),
						keyVersion: { type: 'integer', enum: [1] },
						grant: {
							type: 'object',
							required: ['envelope'],
							additionalProperties: false,
							properties: { envelope: wrapped },
						},
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const vault = await create(userId, request.body);
			return withEtag(reply, vault.revision).status(201).send(vault);
		}
	);

	fastify.patch<{ Params: { id: string }; Body: { name: string } }>(
		'/api/v1/vaults/:id',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['name'],
					additionalProperties: false,
					properties: { name: sealed(512) },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			const result = await rename(
				userId,
				request.params.id,
				revision,
				request.body.name
			);
			return withEtag(reply, result.revision).send(result);
		}
	);

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/vaults/:id',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			await remove(userId, request.params.id, revision);
			return reply.status(204).send();
		}
	);
};
