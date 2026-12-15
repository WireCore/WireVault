import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireUnlockedUser } from 'services/AuthService';
import {
	create,
	list,
	people,
	revoke,
	update,
	type GranteeType,
} from 'services/ItemGrantService';
import { id, id4, idParams, version, wrappedFrom } from 'utils/schemas';

type Params = { Params: { id: string } };
type GrantParams = { Params: { id: string; grantId: string } };

const grantParams = {
	type: 'object',
	required: ['id', 'grantId'],
	properties: { id, grantId: id4 },
};
const role = { type: 'string', enum: ['read', 'write'] };

/// Single-item sharing (`services/ItemGrantService`).
export default (fastify: FastifyInstance) => {
	fastify.get<Params>(
		'/api/v1/items/:id/grants',
		{ schema: { params: idParams } },
		async (request) =>
			list(await requireUnlockedUser(request), request.params.id)
	);

	fastify.post<
		Params & {
			Body: {
				granteeType: GranteeType;
				granteeId: string;
				granteeKeyId: number;
				role: 'read' | 'write';
				keyVersion: number;
				senderKeyId: number;
				envelope: string;
			};
		}
	>(
		'/api/v1/items/:id/grants',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: [
						'granteeType',
						'granteeId',
						'granteeKeyId',
						'role',
						'keyVersion',
						'senderKeyId',
						'envelope',
					],
					additionalProperties: false,
					properties: {
						granteeType: {
							type: 'string',
							enum: ['member', 'team', 'user'],
						},
						granteeId: { type: 'string', maxLength: 64 },
						granteeKeyId: version,
						role,
						keyVersion: version,
						senderKeyId: version,
						envelope: wrappedFrom,
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const grant = await authRequest.run(request, () =>
				create(userId, request.params.id, request.body)
			);
			return reply.status(201).send(grant);
		}
	);

	fastify.patch<GrantParams & { Body: { role: 'read' | 'write' } }>(
		'/api/v1/items/:id/grants/:grantId',
		{
			schema: {
				params: grantParams,
				body: {
					type: 'object',
					required: ['role'],
					additionalProperties: false,
					properties: { role },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { id: itemId, grantId } = request.params;
			await authRequest.run(request, () =>
				update(userId, itemId, grantId, request.body.role)
			);
			return reply.status(204).send();
		}
	);

	fastify.delete<GrantParams>(
		'/api/v1/items/:id/grants/:grantId',
		{ schema: { params: grantParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { id: itemId, grantId } = request.params;
			await authRequest.run(request, () =>
				revoke(userId, itemId, grantId)
			);
			return reply.status(204).send();
		}
	);

	fastify.get('/api/v1/people', async (request) =>
		people(await requireUnlockedUser(request))
	);
};
