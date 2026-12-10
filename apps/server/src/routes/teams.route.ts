import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireUnlockedUser } from 'services/AuthService';
import {
	addMemberById,
	create,
	list,
	listMembers,
	remove,
	removeMemberById,
	rename,
	rotate,
	rotationInfo,
	setKey,
	type TeamRotationInput,
} from 'services/TeamService';
import type { TeamKeyInput } from 'services/TeamKeyService';
import { id, version, wrapped } from 'utils/schemas';

type TeamParams = { Params: { teamId: string } };

const short = { type: 'string', maxLength: 64 };
const objectOf = (properties: Record<string, unknown>) => ({
	type: 'object',
	required: Object.keys(properties),
	additionalProperties: false,
	properties,
});
const teamParams = objectOf({ teamId: short });
// Plaintext to the server, like the name of the organisation.
const name = { type: 'string', minLength: 1, maxLength: 200 };
const key = objectOf({
	keyId: { type: 'integer', enum: [1] },
	publicKey: short,
	grants: {
		type: 'array',
		minItems: 1,
		maxItems: 2,
		items: {
			...objectOf({
				granteeType: { type: 'string', enum: ['member', 'org'] },
				granteeId: short,
				envelope: wrapped,
			}),
			properties: {
				granteeType: { type: 'string', enum: ['member', 'org'] },
				granteeId: short,
				envelope: wrapped,
				// The org key id an org wrap was made for.
				orgKeyId: { type: 'integer', minimum: 1 },
			},
		},
	},
});

/// Teams of an organisation. The plugin's own team endpoints that change
/// something are refused (`lib/auth.ts`); every change runs here, under the
/// org lock and inside `authRequest`, so that its audit event carries the
/// address and user agent.
export default (fastify: FastifyInstance) => {
	fastify.get<{ Params: { orgId: string } }>(
		'/api/v1/orgs/:orgId/teams',
		{ schema: { params: objectOf({ orgId: short }) } },
		async (request) =>
			list(await requireUnlockedUser(request), request.params.orgId)
	);

	fastify.post<{
		Params: { orgId: string };
		Body: { id: string; name: string; key: TeamKeyInput };
	}>(
		'/api/v1/orgs/:orgId/teams',
		{
			schema: {
				params: objectOf({ orgId: short }),
				// The id comes from the client: the wraps of the team key
				// name it.
				body: objectOf({ id, name, key }),
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const team = await authRequest.run(request, () =>
				create(userId, request.params.orgId, request.body)
			);
			return reply.status(201).send(team);
		}
	);

	fastify.patch<TeamParams & { Body: { name: string } }>(
		'/api/v1/teams/:teamId',
		{ schema: { params: teamParams, body: objectOf({ name }) } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				rename(userId, request.params.teamId, request.body.name)
			);
			return reply.status(204).send();
		}
	);

	fastify.delete<TeamParams>(
		'/api/v1/teams/:teamId',
		{ schema: { params: teamParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				remove(userId, request.params.teamId)
			);
			return reply.status(204).send();
		}
	);

	fastify.put<TeamParams & { Body: TeamKeyInput }>(
		'/api/v1/teams/:teamId/keys',
		{ schema: { params: teamParams, body: key } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				setKey(userId, request.params.teamId, request.body)
			);
			return reply.status(201).send();
		}
	);

	fastify.get<TeamParams>(
		'/api/v1/teams/:teamId/rotation',
		{ schema: { params: teamParams } },
		async (request) =>
			rotationInfo(
				await requireUnlockedUser(request),
				request.params.teamId
			)
	);

	fastify.post<TeamParams & { Body: TeamRotationInput }>(
		'/api/v1/teams/:teamId/rotation',
		{
			// shortcut: one request re-wraps every vault grant of the team (at
			// most 5000); batch it if teams grow past that.
			bodyLimit: 4 * 1024 * 1024,
			schema: {
				params: teamParams,
				body: {
					...objectOf({
						fromKeyId: version,
						toKeyId: version,
						publicKey: short,
						grants: {
							type: 'array',
							minItems: 1,
							maxItems: 1000,
							items: objectOf({
								granteeType: {
									type: 'string',
									enum: ['member', 'org'],
								},
								granteeId: short,
								keyId: version,
								envelope: wrapped,
							}),
						},
						vaultGrants: {
							type: 'array',
							maxItems: 5000,
							items: objectOf({
								vaultId: id,
								keyVersion: version,
								envelope: wrapped,
							}),
						},
					}),
					required: ['fromKeyId', 'toKeyId', 'publicKey', 'grants'],
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				rotate(userId, request.params.teamId, request.body)
			);
			return reply.status(204).send();
		}
	);

	fastify.get<TeamParams>(
		'/api/v1/teams/:teamId/members',
		{ schema: { params: teamParams } },
		async (request) =>
			listMembers(
				await requireUnlockedUser(request),
				request.params.teamId
			)
	);

	fastify.post<TeamParams & { Body: { memberId: string } }>(
		'/api/v1/teams/:teamId/members',
		{ schema: { params: teamParams, body: objectOf({ memberId: short }) } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				addMemberById(
					userId,
					request.params.teamId,
					request.body.memberId
				)
			);
			return reply.status(204).send();
		}
	);

	fastify.delete<{ Params: { teamId: string; memberId: string } }>(
		'/api/v1/teams/:teamId/members/:memberId',
		{ schema: { params: objectOf({ teamId: short, memberId: short }) } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				removeMemberById(
					userId,
					request.params.teamId,
					request.params.memberId
				)
			);
			return reply.status(204).send();
		}
	);
};
