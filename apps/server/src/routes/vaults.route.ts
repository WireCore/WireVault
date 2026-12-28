import { FastifyInstance, FastifyReply } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireUnlocked, requireUnlockedUser } from 'services/AuthService';
import * as grants from 'services/GrantService';
import {
	clearExposure,
	create,
	putFolders,
	remove,
	type Role,
	update,
} from 'services/VaultService';
import { parseIfMatch } from 'utils/revision';
import {
	id,
	idParams,
	MAX_SEALED_FOLDERS,
	MAX_SEALED_ICON,
	sealed,
	version,
	wrapped,
} from 'utils/schemas';

const envelope = {
	type: 'object',
	required: ['envelope'],
	additionalProperties: false,
	properties: { envelope: wrapped },
};
const role = { type: 'string', enum: ['read', 'write', 'manage'] };
const grantParams = {
	type: 'object',
	required: ['id', 'grantId'],
	properties: { id, grantId: { type: 'string', maxLength: 64 } },
};
type GrantParams = { Params: { id: string; grantId: string } };

export const withEtag = (reply: FastifyReply, revision: number) =>
	reply.header('ETag', `"${revision}"`);

export default (fastify: FastifyInstance) => {
	fastify.post<{
		Body: {
			id: string;
			name: string;
			icon?: string;
			keyVersion: number;
			grant: { envelope: string };
			orgId?: string;
			orgGrant?: { envelope: string; orgKeyId: number };
			data?: boolean;
			teamGrant?: { teamId: string; keyId: number; envelope: string };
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
						icon: sealed(MAX_SEALED_ICON),
						keyVersion: { type: 'integer', enum: [1] },
						// Without `orgId` a private vault and `grant` is wrapped
						// to the user's key; with it `grant` is wrapped to the
						// caller's membership key and `orgGrant` to the org key.
						grant: envelope,
						orgId: { type: 'string', maxLength: 64 },
						// With the org key id it was wrapped to.
						orgGrant: {
							...envelope,
							required: ['envelope', 'orgKeyId'],
							properties: {
								envelope: wrapped,
								orgKeyId: { type: 'integer', minimum: 1 },
							},
						},
						// The hidden data vault of the caller or, with
						// `orgId`, of the organisation (one each).
						data: { type: 'boolean' },
						// An org data vault's grant `manage` to the all-members
						// team, wrapped to its current team key `keyId`.
						teamGrant: {
							type: 'object',
							required: ['teamId', 'keyId', 'envelope'],
							additionalProperties: false,
							properties: {
								teamId: { type: 'string', maxLength: 64 },
								keyId: version,
								envelope: wrapped,
							},
						},
					},
				},
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			const vault = await authRequest.run(request, () =>
				create(userId, keyId, request.body)
			);
			return withEtag(reply, vault.revision).status(201).send(vault);
		}
	);

	fastify.patch<{
		Params: { id: string };
		Body: { name?: string; icon?: string | null };
	}>(
		'/api/v1/vaults/:id',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					minProperties: 1,
					additionalProperties: false,
					properties: {
						name: sealed(512),
						// null removes the picture.
						icon: { ...sealed(MAX_SEALED_ICON), nullable: true },
					},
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

	// `If-Match` is the revision of the tree, not of the vault.
	fastify.put<{
		Params: { id: string };
		Body: { data: string; keyVersion: number };
	}>(
		'/api/v1/vaults/:id/folders',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['data', 'keyVersion'],
					additionalProperties: false,
					properties: {
						data: sealed(MAX_SEALED_FOLDERS),
						keyVersion: version,
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			const result = await putFolders(
				userId,
				request.params.id,
				revision,
				request.body
			);
			return withEtag(reply, result.revision).send(result);
		}
	);

	// `withItems=1`: an own private vault goes with its items.
	fastify.delete<{
		Params: { id: string };
		Querystring: { withItems?: '1' };
	}>(
		'/api/v1/vaults/:id',
		{
			schema: {
				params: idParams,
				querystring: {
					type: 'object',
					properties: { withItems: { type: 'string', enum: ['1'] } },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			await authRequest.run(request, () =>
				remove(
					userId,
					request.params.id,
					revision,
					request.query.withItems === '1'
				)
			);
			return reply.status(204).send();
		}
	);

	// The passwords to change after someone lost access are dealt with.
	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/vaults/:id/exposure',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				clearExposure(userId, request.params.id)
			);
			return reply.status(204).send();
		}
	);

	// The grants of an organisation vault, for whoever manages it. Changes
	// run inside `authRequest` for the address in their audit events.
	fastify.get<{ Params: { id: string } }>(
		'/api/v1/vaults/:id/grants',
		{ schema: { params: idParams } },
		async (request) =>
			grants.list(await requireUnlockedUser(request), request.params.id)
	);

	fastify.post<{
		Params: { id: string };
		Body: {
			memberId?: string;
			membershipKeyId?: number;
			teamId?: string;
			role: Role;
			keyVersion: number;
			envelope: string;
		};
	}>(
		'/api/v1/vaults/:id/grants',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['role', 'keyVersion', 'envelope'],
					// Exactly one grantee; a member with the id of the
					// membership key the envelope is wrapped to.
					oneOf: [
						{ required: ['memberId', 'membershipKeyId'] },
						{
							required: ['teamId'],
							not: {
								anyOf: [
									{ required: ['memberId'] },
									{ required: ['membershipKeyId'] },
								],
							},
						},
					],
					additionalProperties: false,
					properties: {
						memberId: { type: 'string', maxLength: 64 },
						membershipKeyId: version,
						teamId: { type: 'string', maxLength: 64 },
						role,
						keyVersion: version,
						// Wrapped to the member's membership key or the
						// team's public key.
						envelope: wrapped,
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const grant = await authRequest.run(request, () =>
				grants.create(userId, request.params.id, request.body)
			);
			return reply.status(201).send(grant);
		}
	);

	fastify.patch<GrantParams & { Body: { role: Role } }>(
		'/api/v1/vaults/:id/grants/:grantId',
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
			await authRequest.run(request, () =>
				grants.update(
					userId,
					request.params.id,
					request.params.grantId,
					request.body.role
				)
			);
			return reply.status(204).send();
		}
	);

	fastify.delete<GrantParams>(
		'/api/v1/vaults/:id/grants/:grantId',
		{ schema: { params: grantParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				grants.revoke(userId, request.params.id, request.params.grantId)
			);
			return reply.status(204).send();
		}
	);
};
