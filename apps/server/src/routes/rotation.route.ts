import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import { requireUnlocked, requireUnlockedUser } from 'services/AuthService';
import {
	complete,
	fillGrants,
	info,
	itemInfo,
	pendingItems,
	rotateItemKey,
	rotateItems,
	start,
	type RotationFolders,
	type RotationGrant,
	type RotationItem,
} from 'services/RotationService';
import {
	MAX_SEALED_FOLDERS,
	MAX_SEALED_ICON,
	id,
	idParams,
	ITEM_DATA_MAX,
	sealed,
	version,
	wrapped,
	wrappedFrom,
} from 'utils/schemas';

type Params = { Params: { id: string } };

const objectOf = (
	properties: Record<string, unknown>,
	required = Object.keys(properties)
) => ({ type: 'object', required, additionalProperties: false, properties });

/// The new vault key, wrapped to one recipient's current key (`keyId`).
const grants = {
	type: 'array',
	maxItems: 1000,
	items: objectOf({
		granteeType: {
			type: 'string',
			enum: ['user', 'member', 'team', 'org'],
		},
		granteeId: { type: 'string', maxLength: 64 },
		role: { type: 'string', enum: ['read', 'write', 'manage'] },
		keyId: version,
		envelope: wrapped,
	}),
};

/// A rotated item; a tombstone has only `id`, `revision` and the version.
const item = objectOf(
	{
		id,
		revision: { type: 'integer', minimum: 1 },
		itemKey: sealed(512),
		itemKeyVersion: version,
		vaultKeyVersion: version,
		data: sealed(ITEM_DATA_MAX),
		history: {
			type: 'array',
			maxItems: 100,
			items: objectOf({
				revision: { type: 'integer', minimum: 1 },
				data: sealed(ITEM_DATA_MAX),
				itemKeyVersion: version,
			}),
		},
		// The org collection assignment, under the new item key, at the
		// revision the client read; or `dropped`: it did not open, it goes.
		orgMeta: objectOf(
			{
				data: sealed(4096),
				itemKeyVersion: version,
				revision: { type: 'integer', minimum: 1 },
				dropped: { const: true },
			},
			['revision']
		),
		// Every attachment of the item, its metadata under the new item key.
		attachments: {
			type: 'array',
			maxItems: 100,
			items: objectOf({
				id,
				meta: sealed(2048),
				itemKeyVersion: version,
			}),
		},
		// The item grants under the new item key, from the sender key
		// `senderKeyId`, for exactly the item's recipients.
		grants: {
			type: 'array',
			maxItems: 100,
			items: objectOf({
				granteeType: {
					type: 'string',
					enum: ['member', 'team', 'user'],
				},
				granteeId: { type: 'string', maxLength: 64 },
				keyId: version,
				envelope: wrappedFrom,
			}),
		},
		senderKeyId: version,
	},
	['id', 'revision', 'vaultKeyVersion']
);

/// Vault key rotation in resumable batches (`services/RotationService`), and
/// the rotation of a single item's key.
export default (fastify: FastifyInstance) => {
	fastify.get<Params>(
		'/api/v1/items/:id/rotation',
		{ schema: { params: idParams } },
		async (request) =>
			itemInfo(await requireUnlockedUser(request), request.params.id)
	);

	fastify.post<Params & { Body: RotationItem }>(
		'/api/v1/items/:id/rotation',
		{
			bodyLimit: 4 * 1024 * 1024,
			schema: { params: idParams, body: item },
		},
		async (request) => {
			const { userId, keyId } = await requireUnlocked(request);
			return authRequest.run(request, () =>
				rotateItemKey(userId, keyId, request.params.id, request.body)
			);
		}
	);

	fastify.get<Params>(
		'/api/v1/vaults/:id/rotation',
		{ schema: { params: idParams } },
		async (request) =>
			info(await requireUnlockedUser(request), request.params.id)
	);

	fastify.post<
		Params & {
			Body: {
				fromVersion: number;
				toVersion: number;
				name?: string;
				icon?: string;
				folders?: RotationFolders;
				link?: string;
				grants?: RotationGrant[];
			};
		}
	>(
		'/api/v1/vaults/:id/rotation',
		{
			// The folder tree next to 1000 grants.
			bodyLimit: 2 * 1024 * 1024,
			schema: {
				params: idParams,
				// `name`, `link` and `grants` start a rotation; without them it
				// is a takeover.
				body: objectOf(
					{
						fromVersion: version,
						toVersion: version,
						name: sealed(512),
						icon: sealed(MAX_SEALED_ICON),
						// The folder tree under the new key, at the revision
						// the client read; or `dropped`: it did not open.
						folders: {
							...objectOf(
								{
									data: sealed(MAX_SEALED_FOLDERS),
									dropped: { const: true },
									revision: { type: 'integer', minimum: 1 },
								},
								['revision']
							),
							oneOf: [
								{ required: ['data'] },
								{ required: ['dropped'] },
							],
						},
						// The new vault key sealed under the old one.
						link: sealed(512),
						grants,
					},
					['fromVersion', 'toVersion']
				),
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				start(userId, keyId, request.params.id, request.body)
			);
			return reply.status(204).send();
		}
	);

	fastify.get<Params & { Querystring: { limit?: number; after?: string } }>(
		'/api/v1/vaults/:id/rotation/items',
		{
			schema: {
				params: idParams,
				querystring: {
					type: 'object',
					additionalProperties: false,
					properties: {
						limit: { type: 'integer', minimum: 1, maximum: 50 },
						after: id,
					},
				},
			},
		},
		async (request) =>
			pendingItems(
				await requireUnlockedUser(request),
				request.params.id,
				request.query.limit ?? 50,
				request.query.after
			)
	);

	fastify.post<Params & { Body: { items: RotationItem[] } }>(
		'/api/v1/vaults/:id/rotation/items',
		{
			bodyLimit: 4 * 1024 * 1024,
			schema: {
				params: idParams,
				body: objectOf({
					items: {
						type: 'array',
						minItems: 1,
						maxItems: 50,
						items: item,
					},
				}),
			},
		},
		async (request) => {
			const { userId, keyId } = await requireUnlocked(request);
			return authRequest.run(request, () =>
				rotateItems(
					userId,
					keyId,
					request.params.id,
					request.body.items
				)
			);
		}
	);

	fastify.put<
		Params & { Body: { toVersion: number; grants: RotationGrant[] } }
	>(
		'/api/v1/vaults/:id/rotation/grants',
		{
			schema: {
				params: idParams,
				body: objectOf({ toVersion: version, grants }),
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await fillGrants(userId, keyId, request.params.id, request.body);
			return reply.status(204).send();
		}
	);

	fastify.post<Params & { Body: { toVersion: number } }>(
		'/api/v1/vaults/:id/rotation/complete',
		{
			schema: {
				params: idParams,
				body: objectOf({ toVersion: version }),
			},
		},
		async (request, reply) => {
			const { userId, keyId } = await requireUnlocked(request);
			await authRequest.run(request, () =>
				complete(
					userId,
					keyId,
					request.params.id,
					request.body.toVersion
				)
			);
			return reply.status(204).send();
		}
	);
};
