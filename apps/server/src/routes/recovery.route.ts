import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import {
	requireFreshUser,
	requireUnlockedUser,
	requireUser,
	userOrIp,
} from 'services/AuthService';
import {
	approve,
	createRequest,
	deleteRequest,
	listRequests,
} from 'services/RecoveryService';
import { version, wrapped } from 'utils/schemas';

const orgParams = {
	type: 'object',
	required: ['orgId'],
	properties: { orgId: { type: 'string', maxLength: 64 } },
};
const idParams = {
	type: 'object',
	required: ['id'],
	properties: { id: { type: 'string', maxLength: 64 } },
};
const limit = (max: number) => ({
	rateLimit: { max, timeWindow: '1 minute', keyGenerator: userOrIp },
});

/// Recovery requests of an account through an org (see RecoveryService).
/// Changes run inside `authRequest`, so that their audit events carry the
/// address and user agent.
export default (fastify: FastifyInstance) => {
	// Without the key proof: the member lost the active key.
	fastify.post<{ Params: { orgId: string }; Body: { userKeyId: number } }>(
		'/api/v1/orgs/:orgId/recovery-requests',
		{
			schema: {
				params: orgParams,
				body: {
					type: 'object',
					required: ['userKeyId'],
					additionalProperties: false,
					properties: { userKeyId: version },
				},
			},
			config: limit(5),
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			const id = await authRequest.run(request, () =>
				createRequest(
					userId,
					request.params.orgId,
					request.body.userKeyId
				)
			);
			return reply.status(201).send({ id });
		}
	);

	fastify.get<{ Params: { orgId: string } }>(
		'/api/v1/orgs/:orgId/recovery-requests',
		{ schema: { params: orgParams } },
		async (request) =>
			listRequests(
				await requireUnlockedUser(request),
				request.params.orgId
			)
	);

	fastify.post<{ Params: { id: string }; Body: { privateWrap: string } }>(
		'/api/v1/recovery-requests/:id/approve',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['privateWrap'],
					additionalProperties: false,
					properties: { privateWrap: wrapped },
				},
			},
			config: limit(10),
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				approve(userId, request.params.id, request.body.privateWrap)
			);
			return reply.status(204).send();
		}
	);

	// The member cancels without the proof (they may have lost the key); a
	// manager rejects with it.
	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/recovery-requests/:id',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUser(request);
			await authRequest.run(request, () =>
				deleteRequest(userId, request.params.id, () =>
					requireUnlockedUser(request)
				)
			);
			return reply.status(204).send();
		}
	);
};
