import { FastifyInstance, FastifyRequest } from 'fastify';
import { isWireCloud } from 'globals';
import { authRequest } from 'services/AuditService';
import {
	requireAdmin,
	requireFreshUser,
	requireUser,
} from 'services/AuthService';
import { requireMember } from 'services/OrgService';
import {
	create,
	list,
	remove,
	sendTest,
	setEnabled,
} from 'services/WebhookService';

type Scope = (
	request: FastifyRequest,
	change: boolean
) => Promise<{ userId: string; orgId: string | null }>;

const short = { type: 'string', maxLength: 64 };

/// The SIEM webhooks of an organisation (owners and admins) and of the
/// instance (instance admin). Changes need a fresh sign-in (403 A-RA).
export default (fastify: FastifyInstance) => {
	const params = (names: string[]) => ({
		type: 'object',
		required: names,
		properties: Object.fromEntries(names.map((n) => [n, short])),
	});

	const routes = (prefix: string, names: string[], scope: Scope) => {
		const one = [...names, 'id'];
		fastify.get(
			prefix,
			{ schema: { params: params(names) } },
			async (request) => list((await scope(request, false)).orgId)
		);

		fastify.post<{ Body: { url: string } }>(
			prefix,
			{
				schema: {
					params: params(names),
					body: {
						type: 'object',
						required: ['url'],
						additionalProperties: false,
						properties: {
							url: {
								type: 'string',
								minLength: 1,
								maxLength: 2048,
							},
						},
					},
				},
			},
			async (request, reply) => {
				const { userId, orgId } = await scope(request, true);
				const created = await authRequest.run(request, () =>
					create(userId, orgId, request.body.url)
				);
				return reply.status(201).send(created);
			}
		);

		fastify.patch<{ Params: { id: string }; Body: { enabled: boolean } }>(
			`${prefix}/:id`,
			{
				schema: {
					params: params(one),
					body: {
						type: 'object',
						required: ['enabled'],
						additionalProperties: false,
						properties: { enabled: { type: 'boolean' } },
					},
				},
			},
			async (request, reply) => {
				const { userId, orgId } = await scope(request, true);
				await authRequest.run(request, () =>
					setEnabled(
						userId,
						orgId,
						request.params.id,
						request.body.enabled
					)
				);
				return reply.status(204).send();
			}
		);

		fastify.delete<{ Params: { id: string } }>(
			`${prefix}/:id`,
			{ schema: { params: params(one) } },
			async (request, reply) => {
				const { userId, orgId } = await scope(request, true);
				await authRequest.run(request, () =>
					remove(userId, orgId, request.params.id)
				);
				return reply.status(204).send();
			}
		);

		// Each test is a request to the endpoint: limited.
		fastify.post<{ Params: { id: string } }>(
			`${prefix}/:id/test`,
			{
				schema: { params: params(one) },
				config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
			},
			async (request) => {
				const { userId, orgId } = await scope(request, false);
				return sendTest(userId, orgId, request.params.id, request.ip);
			}
		);
	};

	routes(
		'/api/v1/orgs/:orgId/webhooks',
		['orgId'],
		async (request, change) => {
			const userId = change
				? await requireFreshUser(request)
				: await requireUser(request);
			const { orgId } = request.params as { orgId: string };
			await requireMember(userId, orgId, true);
			return { userId, orgId };
		}
	);

	// `wirecloud` mode has no instance admin (see admin.route.ts).
	if (!isWireCloud()) {
		routes('/api/v1/admin/webhooks', [], async (request, change) => {
			const userId = await requireAdmin(request);
			if (change) await requireFreshUser(request);
			return { userId, orgId: null };
		});
	}
};
