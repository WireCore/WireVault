import { normalizeIP } from '@fastify/rate-limit';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireFreshUser, requireUnlockedUser } from 'services/AuthService';
import {
	create,
	createToken,
	list,
	openTokenSession,
	remove,
	revokeToken,
} from 'services/ServiceAccountService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { sealed, version, wrapped } from 'utils/schemas';

type Params = { Params: { orgId: string } };
type AccountParams = { Params: { orgId: string; id: string } };

const short = { type: 'string', maxLength: 64 };
const uuid = {
	type: 'string',
	pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
};
const base64Key = { type: 'string', maxLength: 64 };
const name = { type: 'string', minLength: 1, maxLength: 64 };
const params = {
	type: 'object',
	required: ['orgId'],
	properties: { orgId: short },
};
const accountParams = {
	type: 'object',
	required: ['orgId', 'id'],
	properties: { orgId: short, id: short },
};

/// The token limit's key: the token from this address (IPv6 by its /64),
/// read from the validated body.
const tokenLimitKey = (request: FastifyRequest) =>
	`token:${(request.body as { tokenId: string }).tokenId}:${normalizeIP(request.ip)}`;

/// Fresh and unlocked: the changes that create or remove access.
async function freshManager(request: Parameters<typeof requireFreshUser>[0]) {
	await requireFreshUser(request);
	return requireUnlockedUser(request);
}

/// Automation service accounts of an organisation (phase 5): owners and
/// admins create, list and delete them and their tokens; the CLI signs in
/// with a token. Changes run inside `authRequest` for their audit events.
export default (fastify: FastifyInstance) => {
	// Checked by hand: no `x-ratelimit-*` header, and the text names the limit.
	const addressLimit = fastify.createRateLimit({
		max: 120,
		timeWindow: '1 minute',
	});
	const tokenLimit = fastify.createRateLimit({
		max: 60,
		timeWindow: '1 minute',
		keyGenerator: tokenLimitKey,
	});
	const within =
		(limit: typeof addressLimit, what: string) =>
		async (request: FastifyRequest, reply: FastifyReply) => {
			const counted = await limit(request);
			if (!counted.isAllowed && counted.isExceeded) {
				reply.header('retry-after', counted.ttlInSeconds);
				throw new HttpError(
					429,
					ErrorCodes.RATE_LIMITED,
					`Too many sign-ins ${what}, retry in ${counted.ttlInSeconds} seconds`
				);
			}
		};

	fastify.post<
		Params & {
			Body: {
				name: string;
				publicKey: string;
				membership: { publicKey: string; privateWrap: string };
				orgWrap: { orgKeyId: number; envelope: string };
			};
		}
	>(
		'/api/v1/orgs/:orgId/service-accounts',
		{
			schema: {
				params,
				body: {
					type: 'object',
					required: ['name', 'publicKey', 'membership', 'orgWrap'],
					additionalProperties: false,
					properties: {
						name,
						publicKey: base64Key,
						membership: {
							type: 'object',
							required: ['publicKey', 'privateWrap'],
							additionalProperties: false,
							properties: {
								publicKey: base64Key,
								privateWrap: wrapped,
							},
						},
						// The account private key wrapped to the org key.
						orgWrap: {
							type: 'object',
							required: ['orgKeyId', 'envelope'],
							additionalProperties: false,
							properties: {
								orgKeyId: version,
								envelope: wrapped,
							},
						},
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await freshManager(request);
			const created = await authRequest.run(request, () =>
				create(userId, request.params.orgId, request.body)
			);
			return reply.status(201).send(created);
		}
	);

	fastify.get<Params>(
		'/api/v1/orgs/:orgId/service-accounts',
		{ schema: { params } },
		async (request) =>
			list(await requireUnlockedUser(request), request.params.orgId)
	);

	fastify.delete<AccountParams>(
		'/api/v1/orgs/:orgId/service-accounts/:id',
		{ schema: { params: accountParams } },
		async (request, reply) => {
			const userId = await freshManager(request);
			await authRequest.run(request, () =>
				remove(userId, request.params.orgId, request.params.id)
			);
			return reply.status(204).send();
		}
	);

	fastify.post<
		AccountParams & {
			Body: {
				tokenId: string;
				authKeyHash: string;
				wrappedKey: string;
				expiresAt: string;
				name?: string;
			};
		}
	>(
		'/api/v1/orgs/:orgId/service-accounts/:id/tokens',
		{
			schema: {
				params: accountParams,
				body: {
					type: 'object',
					required: [
						'tokenId',
						'authKeyHash',
						'wrappedKey',
						'expiresAt',
					],
					additionalProperties: false,
					properties: {
						tokenId: uuid,
						authKeyHash: base64Key,
						// The private account key sealed with `wrapKey`.
						wrappedKey: sealed(512),
						expiresAt: { type: 'string', maxLength: 40 },
						name,
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await freshManager(request);
			const token = await authRequest.run(request, () =>
				createToken(
					userId,
					request.params.orgId,
					request.params.id,
					request.body
				)
			);
			return reply.status(201).send(token);
		}
	);

	// No fresh session: revoking is what a manager does in a hurry.
	fastify.delete<{ Params: { orgId: string; id: string; tokenId: string } }>(
		'/api/v1/orgs/:orgId/service-accounts/:id/tokens/:tokenId',
		{
			schema: {
				params: {
					type: 'object',
					required: ['orgId', 'id', 'tokenId'],
					properties: { orgId: short, id: short, tokenId: short },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { orgId, id, tokenId } = request.params;
			await authRequest.run(request, () =>
				revokeToken(userId, orgId, id, tokenId)
			);
			return reply.status(204).send();
		}
	);

	// Without a session: the token's `authKey` is the credential.
	fastify.post<{ Body: { tokenId: string; authKey: string } }>(
		'/api/v1/service/token-session',
		{
			schema: {
				body: {
					type: 'object',
					required: ['tokenId', 'authKey'],
					additionalProperties: false,
					// Only a length bound: anything malformed is the same 401
					// SA-TOK as a wrong token (checked by the service).
					properties: {
						tokenId: { type: 'string', maxLength: 128 },
						// 32 bytes, base64url without padding.
						authKey: { type: 'string', maxLength: 128 },
					},
				},
			},
			// 120 per minute and address (IPv6 by its /64), counted before
			// anything reads the database, then 60 per minute and token from
			// one address, so that nobody elsewhere uses up a token's
			// sign-ins. Neither depends on whether the token exists, and no
			// header names a limit: the answer never tells whether it does.
			config: { rateLimit: false },
			onRequest: within(addressLimit, 'from this address'),
			preHandler: within(tokenLimit, 'with this token'),
		},
		async (request, reply) =>
			reply
				.status(201)
				.send(
					await openTokenSession(
						request,
						request.body.tokenId,
						request.body.authKey
					)
				)
	);
};
