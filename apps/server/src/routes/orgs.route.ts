import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import {
	requireFreshUser,
	requireUnlocked,
	requireUnlockedUser,
} from 'services/AuthService';
import {
	getEnvelopes,
	rotate,
	setRecoveryWrap,
	stageVaultGrants,
} from 'services/MembershipKeyService';
import {
	createOrgKeys,
	createOwnMembershipKey,
	rekey,
	rekeyInfo,
} from 'services/OrgKeyService';
import {
	invitationLookup,
	listAudit,
	listInvitations,
	listMembers,
	setPolicy,
} from 'services/OrgService';
import { version, wrapped } from 'utils/schemas';

type Params = { Params: { orgId: string } };

const params = {
	type: 'object',
	required: ['orgId'],
	properties: { orgId: { type: 'string', maxLength: 64 } },
};
const publicKey = { type: 'string', maxLength: 64 };
/// Member vault grants of a membership key rotation, re-wrapped.
const vaultGrantsSchema = {
	type: 'array',
	maxItems: 5000,
	items: {
		type: 'object',
		required: ['vaultId', 'keyVersion', 'envelope'],
		additionalProperties: false,
		properties: {
			vaultId: { type: 'string', maxLength: 64 },
			keyVersion: version,
			envelope: wrapped,
		},
	},
};
const keyId = { type: 'integer', enum: [1] };
const membership = {
	type: 'object',
	required: ['publicKey', 'privateWrap'],
	additionalProperties: false,
	properties: { publicKey, privateWrap: wrapped },
};

/// Organisations themselves, members and invitations belong to the
/// better-auth plugin (`/api/auth/organization/*`); here are the keys, the
/// D36 policy and the reads the plugin does not offer. Members only: everyone
/// else gets 404 O-NF. Changes run inside `authRequest`, so that their audit
/// events carry the address and user agent.
export default (fastify: FastifyInstance) => {
	// Public (no session): the join page of an invitation link.
	fastify.get<{ Params: { id: string } }>(
		'/api/v1/org-invitations/:id',
		{
			schema: {
				params: {
					type: 'object',
					required: ['id'],
					properties: { id: { type: 'string', maxLength: 64 } },
				},
			},
			config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
		},
		async (request) => invitationLookup(request.params.id)
	);

	fastify.put<
		Params & {
			Body: {
				keyId: number;
				publicKey: string;
				membership?: { publicKey: string; privateWrap: string };
				grant: { envelope: string };
			};
		}
	>(
		'/api/v1/orgs/:orgId/keys',
		{
			schema: {
				params,
				body: {
					type: 'object',
					required: ['keyId', 'publicKey', 'grant'],
					additionalProperties: false,
					properties: {
						keyId,
						publicKey,
						membership,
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
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				createOrgKeys(userId, keyId, request.params.orgId, request.body)
			);
			return reply.status(201).send();
		}
	);

	// A new org key: without holders, or stale (rotation step 1).
	fastify.get<Params>(
		'/api/v1/orgs/:orgId/keys/rekey',
		{ schema: { params } },
		async (request) =>
			rekeyInfo(await requireUnlockedUser(request), request.params.orgId)
	);

	fastify.post<
		Params & {
			Body: {
				keyId: number;
				publicKey: string;
				grants: { memberId: string; keyId: number; envelope: string }[];
				teamOrgGrants?: { teamId: string; envelope: string }[];
				vaultOrgGrants?: {
					vaultId: string;
					keyVersion: number;
					envelope: string;
				}[];
				serviceAccountWraps?: { accountId: string; envelope: string }[];
			};
		}
	>(
		'/api/v1/orgs/:orgId/keys/rekey',
		{
			// shortcut: one request re-wraps every org vault (at most 5000, about
			// 600 bytes each); batch it if organisations grow past that.
			bodyLimit: 4 * 1024 * 1024,
			schema: {
				params,
				body: {
					type: 'object',
					required: ['keyId', 'publicKey', 'grants'],
					additionalProperties: false,
					properties: {
						keyId: { type: 'integer', minimum: 2 },
						publicKey,
						// Wrapped to each recipient's membership key `keyId`.
						grants: {
							type: 'array',
							minItems: 1,
							maxItems: 1000,
							items: {
								type: 'object',
								required: ['memberId', 'keyId', 'envelope'],
								additionalProperties: false,
								properties: {
									memberId: { type: 'string', maxLength: 64 },
									keyId: version,
									envelope: wrapped,
								},
							},
						},
						// Team keys wrapped to the new org key.
						teamOrgGrants: {
							type: 'array',
							maxItems: 1000,
							items: {
								type: 'object',
								required: ['teamId', 'envelope'],
								additionalProperties: false,
								properties: {
									teamId: { type: 'string', maxLength: 64 },
									envelope: wrapped,
								},
							},
						},
						// Vault keys wrapped to the new org key (stale case).
						vaultOrgGrants: {
							type: 'array',
							maxItems: 5000,
							items: {
								type: 'object',
								required: ['vaultId', 'keyVersion', 'envelope'],
								additionalProperties: false,
								properties: {
									vaultId: { type: 'string', maxLength: 64 },
									keyVersion: version,
									envelope: wrapped,
								},
							},
						},
						// Automation account keys wrapped to the new org key.
						serviceAccountWraps: {
							type: 'array',
							maxItems: 50,
							items: {
								type: 'object',
								required: ['accountId', 'envelope'],
								additionalProperties: false,
								properties: {
									accountId: {
										type: 'string',
										maxLength: 64,
									},
									envelope: wrapped,
								},
							},
						},
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				rekey(userId, request.params.orgId, request.body)
			);
			return reply.status(204).send();
		}
	);

	fastify.put<
		Params & {
			Body: { keyId: number; publicKey: string; privateWrap: string };
		}
	>(
		'/api/v1/orgs/:orgId/membership-key',
		{
			schema: {
				params,
				body: {
					...membership,
					required: ['keyId', ...membership.required],
					properties: { keyId, ...membership.properties },
				},
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				createOwnMembershipKey(
					userId,
					keyId,
					request.params.orgId,
					request.body
				)
			);
			return reply.status(201).send();
		}
	);

	// The own membership key wrapped to the org key, while recovery is on.
	fastify.put<Params & { Body: { orgKeyId: number; envelope: string } }>(
		'/api/v1/orgs/:orgId/membership-key/recovery',
		{
			schema: {
				params,
				body: {
					type: 'object',
					required: ['orgKeyId', 'envelope'],
					additionalProperties: false,
					properties: { orgKeyId: version, envelope: wrapped },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				setRecoveryWrap(userId, request.params.orgId, request.body)
			);
			return reply.status(204).send();
		}
	);

	// Every envelope wrapped to the own membership key, for its rotation.
	fastify.get<Params>(
		'/api/v1/orgs/:orgId/membership-key/envelopes',
		{ schema: { params } },
		async (request) =>
			getEnvelopes(
				await requireUnlockedUser(request),
				request.params.orgId
			)
	);

	// Vault grants of a membership key rotation, sent ahead in pages.
	fastify.post<
		Params & {
			Body: {
				keyId: number;
				publicKey: string;
				vaultGrants: {
					vaultId: string;
					keyVersion: number;
					envelope: string;
				}[];
			};
		}
	>(
		'/api/v1/orgs/:orgId/membership-key/rotate/vault-grants',
		{
			bodyLimit: 4 * 1024 * 1024,
			schema: {
				params,
				body: {
					type: 'object',
					required: ['keyId', 'publicKey', 'vaultGrants'],
					additionalProperties: false,
					properties: {
						keyId: version,
						publicKey,
						vaultGrants: vaultGrantsSchema,
					},
				},
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				stageVaultGrants(
					userId,
					keyId,
					request.params.orgId,
					request.body
				)
			);
			return reply.status(204).send();
		}
	);

	fastify.post<
		Params & {
			Body: {
				keyId: number;
				publicKey: string;
				privateWrap: string;
				recovery: { orgKeyId: number; envelope: string } | null;
				vaultGrants: {
					vaultId: string;
					keyVersion: number;
					envelope: string;
				}[];
				teamKeyGrants: {
					teamId: string;
					keyId: number;
					envelope: string;
				}[];
				orgKeyGrants: { keyId: number; envelope: string }[];
			};
		}
	>(
		'/api/v1/orgs/:orgId/membership-key/rotate',
		{
			// At most 5000 vault grants, about 600 bytes each; more are sent
			// ahead in pages (`…/rotate/vault-grants`).
			bodyLimit: 4 * 1024 * 1024,
			schema: {
				params,
				body: {
					type: 'object',
					required: [
						'keyId',
						'publicKey',
						'privateWrap',
						'recovery',
						'vaultGrants',
						'teamKeyGrants',
						'orgKeyGrants',
					],
					additionalProperties: false,
					properties: {
						keyId: version,
						publicKey,
						privateWrap: wrapped,
						// The new key wrapped to the org key, while recovery is on.
						recovery: {
							type: ['object', 'null'],
							required: ['orgKeyId', 'envelope'],
							additionalProperties: false,
							properties: {
								orgKeyId: version,
								envelope: wrapped,
							},
						},
						vaultGrants: vaultGrantsSchema,
						teamKeyGrants: {
							type: 'array',
							maxItems: 1000,
							items: {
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
						orgKeyGrants: {
							type: 'array',
							maxItems: 10,
							items: {
								type: 'object',
								required: ['keyId', 'envelope'],
								additionalProperties: false,
								properties: {
									keyId: version,
									envelope: wrapped,
								},
							},
						},
					},
				},
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				rotate(userId, keyId, request.params.orgId, request.body)
			);
			return reply.status(204).send();
		}
	);

	fastify.get<Params>(
		'/api/v1/orgs/:orgId/members',
		{ schema: { params } },
		async (request) =>
			listMembers(
				await requireUnlockedUser(request),
				request.params.orgId
			)
	);

	fastify.get<Params>(
		'/api/v1/orgs/:orgId/invitations',
		{ schema: { params } },
		async (request) =>
			listInvitations(
				await requireUnlockedUser(request),
				request.params.orgId
			)
	);

	fastify.patch<
		Params & {
			Body: {
				adminsSeeAllVaults?: boolean;
				recoveryEnabled?: boolean;
				exportAllowed?: boolean;
			};
		}
	>(
		'/api/v1/orgs/:orgId/policy',
		{
			schema: {
				params,
				body: {
					type: 'object',
					minProperties: 1,
					additionalProperties: false,
					properties: {
						adminsSeeAllVaults: { type: 'boolean' },
						recoveryEnabled: { type: 'boolean' },
						exportAllowed: { type: 'boolean' },
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				setPolicy(userId, request.params.orgId, request.body)
			);
			return reply.status(204).send();
		}
	);

	fastify.get<Params & { Querystring: { before?: string; limit?: number } }>(
		'/api/v1/orgs/:orgId/audit',
		{
			schema: {
				params,
				querystring: {
					type: 'object',
					additionalProperties: false,
					properties: {
						before: { type: 'string', maxLength: 64 },
						limit: {
							type: 'integer',
							minimum: 1,
							maximum: 100,
							default: 50,
						},
					},
				},
			},
		},
		async (request) =>
			listAudit(
				await requireUnlockedUser(request),
				request.params.orgId,
				request.query.before,
				request.query.limit ?? 50
			)
	);
};
