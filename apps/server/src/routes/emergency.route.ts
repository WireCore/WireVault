import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import {
	requireFreshUser,
	requireUnlocked,
	requireUnlockedUser,
	session,
	userOrIp,
} from 'services/AuthService';
import {
	accept,
	approve,
	elapse,
	invite,
	list,
	putWraps,
	reject,
	requestAccess,
	revoke,
	setPin,
	takeover,
	takeoverChallenge,
} from 'services/EmergencyService';
import type { Wrap } from 'services/KeyService';
import { toBase64 } from 'utils/http';
import { id, id4, sealed, version, wrap, wrappedFrom } from 'utils/schemas';

const params = {
	type: 'object',
	required: ['id'],
	properties: { id: id4 },
};
const limit = (max: number) => ({
	rateLimit: { max, timeWindow: '1 minute', keyGenerator: userOrIp },
});

/// Emergency access (see EmergencyService). Every route needs an unlocked
/// session; changes run inside `authRequest`, so that their audit events
/// carry the address and user agent.
export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/emergency', async (request) =>
		list(await requireUnlockedUser(request))
	);

	fastify.post<{
		Body: { email: string; kind: string; waitDays: number };
	}>(
		'/api/v1/emergency/contacts',
		{
			schema: {
				body: {
					type: 'object',
					required: ['email', 'kind', 'waitDays'],
					additionalProperties: false,
					properties: {
						email: {
							type: 'string',
							maxLength: 255,
							pattern: '^[^\\s@]+@[^\\s@]+$',
						},
						kind: { type: 'string', enum: ['view', 'takeover'] },
						waitDays: { type: 'integer', minimum: 1, maximum: 30 },
					},
				},
			},
			config: limit(10),
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const contact = await authRequest.run(request, () =>
				invite(userId, request.body)
			);
			return reply.status(201).send(contact);
		}
	);

	// The person's own steps and the owner's decisions: one route each.
	const steps = {
		accept,
		request: requestAccess,
		reject,
		approve,
	};
	for (const [step, run] of Object.entries(steps)) {
		fastify.post<{ Params: { id: string } }>(
			`/api/v1/emergency/contacts/:id/${step}`,
			{ schema: { params }, config: limit(20) },
			async (request, reply) => {
				const userId = await requireUnlockedUser(request);
				await authRequest.run(request, () =>
					run(userId, request.params.id)
				);
				return reply.status(204).send();
			}
		);
	}

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/emergency/contacts/:id',
		{ schema: { params } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				revoke(userId, request.params.id)
			);
			return reply.status(204).send();
		}
	);

	fastify.put<{ Params: { id: string }; Body: { pin: string } }>(
		'/api/v1/emergency/contacts/:id/pin',
		{
			schema: {
				params,
				body: {
					type: 'object',
					required: ['pin'],
					additionalProperties: false,
					properties: { pin: sealed(1024) },
				},
			},
			config: limit(20),
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				setPin(userId, request.params.id, request.body.pin)
			);
			return reply.status(204).send();
		}
	);

	fastify.put<{
		Params: { id: string };
		Body: {
			granteeKeyId: number;
			vaults?: {
				vaultId: string;
				keyVersion: number;
				envelope: string;
			}[];
			account?: { envelope: string };
		};
	}>(
		'/api/v1/emergency/contacts/:id/wraps',
		{
			schema: {
				params,
				body: {
					type: 'object',
					required: ['granteeKeyId'],
					additionalProperties: false,
					properties: {
						granteeKeyId: version,
						vaults: {
							type: 'array',
							maxItems: 1000,
							items: {
								type: 'object',
								required: ['vaultId', 'keyVersion', 'envelope'],
								additionalProperties: false,
								properties: {
									vaultId: id,
									keyVersion: version,
									envelope: wrappedFrom,
								},
							},
						},
						account: {
							type: 'object',
							required: ['envelope'],
							additionalProperties: false,
							properties: { envelope: wrappedFrom },
						},
					},
				},
			},
			config: limit(20),
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				putWraps(userId, keyId, request.params.id, request.body)
			);
			return reply.status(204).send();
		}
	);

	fastify.post<{ Params: { id: string } }>(
		'/api/v1/emergency/contacts/:id/takeover/challenge',
		{ schema: { params }, config: limit(10) },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { session: current } = await session(request);
			const { id, serverPublicKey, nonce } = await takeoverChallenge(
				userId,
				current.id,
				request.params.id
			);
			return reply.status(201).send({
				id,
				serverPublicKey: toBase64(serverPublicKey),
				nonce: toBase64(nonce),
			});
		}
	);

	fastify.post<{
		Params: { id: string };
		Body: { challengeId: string; tag: string; password: Wrap };
	}>(
		'/api/v1/emergency/contacts/:id/takeover',
		{
			schema: {
				params,
				body: {
					type: 'object',
					required: ['challengeId', 'tag', 'password'],
					additionalProperties: false,
					properties: {
						challengeId: { type: 'string', maxLength: 64 },
						tag: { type: 'string', maxLength: 64 },
						password: wrap,
					},
				},
			},
			config: limit(5),
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			await requireUnlockedUser(request);
			const { session: current } = await session(request);
			await authRequest.run(request, () =>
				takeover(userId, current.id, request.params.id, request.body)
			);
			return reply.status(204).send();
		}
	);
};

/// Only with `WIREVAULT_TEST_ROUTES=1` (E2E): ends the wait of a request at
/// once. Production images never set it.
export function emergencyTestRoutes(fastify: FastifyInstance) {
	fastify.post<{ Params: { id: string } }>(
		'/api/v1/test/emergency/:id/elapse',
		{ schema: { params } },
		async (request, reply) => {
			await elapse(await requireUnlockedUser(request), request.params.id);
			return reply.status(204).send();
		}
	);
}
