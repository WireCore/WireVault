import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import {
	requireFreshUser,
	requireUnlocked,
	requireUnlockedUser,
} from 'services/AuthService';
import {
	create,
	openSession,
	setup,
	status,
} from 'services/ProvisionerService';

type Params = { Params: { orgId: string } };

const params = {
	type: 'object',
	required: ['orgId'],
	properties: { orgId: { type: 'string', maxLength: 64 } },
};

/// The organisation's provisioner, a service account that confirms key
/// requests (phase 2c2): created and watched by owners and admins, set up
/// once by the CLI with the setup token.
export default (fastify: FastifyInstance) => {
	fastify.post<Params>(
		'/api/v1/orgs/:orgId/provisioner',
		{ schema: { params } },
		async (request, reply) => {
			await requireFreshUser(request);
			const { userId, keyId } = await requireUnlocked(request);
			const created = await authRequest.run(request, () =>
				create(userId, keyId, request.params.orgId)
			);
			return reply.status(201).send(created);
		}
	);

	fastify.get<Params>(
		'/api/v1/orgs/:orgId/provisioner',
		{ schema: { params } },
		async (request) =>
			status(await requireUnlockedUser(request), request.params.orgId)
	);

	// Without a session: the setup token is the credential.
	fastify.post<{ Body: { token: string; publicKey: string } }>(
		'/api/v1/service/setup',
		{
			schema: {
				body: {
					type: 'object',
					required: ['token', 'publicKey'],
					additionalProperties: false,
					properties: {
						token: { type: 'string', maxLength: 128 },
						publicKey: { type: 'string', maxLength: 64 },
					},
				},
			},
			config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
		},
		async (request, reply) => {
			const done = await authRequest.run(request, () =>
				setup(request.body.token, request.body.publicKey)
			);
			return reply.status(201).send(done);
		}
	);

	// Without a session: the API token is the credential.
	fastify.post<{ Body: { token: string } }>(
		'/api/v1/service/session',
		{
			schema: {
				body: {
					type: 'object',
					required: ['token'],
					additionalProperties: false,
					properties: { token: { type: 'string', maxLength: 128 } },
				},
			},
			config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
		},
		async (request, reply) =>
			reply.status(201).send(await openSession(request.body.token))
	);
};
