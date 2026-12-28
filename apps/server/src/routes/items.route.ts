import { FastifyInstance } from 'fastify';
import { requireUnlockedUser } from 'services/AuthService';
import {
	create,
	exportHistory,
	history,
	importItems,
	move,
	purge,
	restore,
	trash,
	update,
} from 'services/ItemService';
import { putMeta } from 'services/FolderService';
import { putOrgMeta } from 'services/ItemOrgMetaService';
import { getStorageLimits } from 'services/StorageService';
import { authRequest } from 'services/AuditService';
import { parseIfMatch } from 'utils/revision';
import {
	id,
	idParams,
	ITEM_BODY_LIMIT,
	ITEM_DATA_MAX,
	sealed,
	version,
} from 'utils/schemas';
import { withEtag } from './vaults.route';

type Fields = {
	itemKey: string;
	itemKeyVersion: number;
	vaultKeyVersion: number;
	schemaVersion: number;
	data: string;
};

const IMPORT_BODY_LIMIT = 8 * 1024 * 1024;

type ImportEntry = Fields & {
	id: string;
	trashed?: boolean;
	meta?: string;
	orgMeta?: { data: string; itemKeyVersion: number };
	history?: { data: string; schemaVersion: number; itemKeyVersion: number }[];
};

const fields = {
	itemKey: sealed(512),
	itemKeyVersion: version,
	vaultKeyVersion: version,
	schemaVersion: version,
	data: sealed(ITEM_DATA_MAX),
};

/// What everyone in the vault shares about an item, sealed with its key.
const orgMeta = {
	type: 'object',
	required: ['data', 'itemKeyVersion'],
	additionalProperties: false,
	properties: { data: sealed(4096), itemKeyVersion: version },
};

export default (fastify: FastifyInstance) => {
	fastify.post<{ Params: { id: string }; Body: Fields & { id: string } }>(
		'/api/v1/vaults/:id/items',
		{
			bodyLimit: ITEM_BODY_LIMIT,
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['id', ...Object.keys(fields)],
					additionalProperties: false,
					properties: { id, ...fields },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await create(userId, {
				...request.body,
				vaultId: request.params.id,
			});
			return withEtag(reply, 1).status(201).send({ revision: 1 });
		}
	);

	fastify.post<{ Params: { id: string }; Body: { items: ImportEntry[] } }>(
		'/api/v1/vaults/:id/items/import',
		{
			bodyLimit: IMPORT_BODY_LIMIT,
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['items'],
					additionalProperties: false,
					properties: {
						items: {
							type: 'array',
							maxItems: 100,
							items: {
								type: 'object',
								required: ['id', ...Object.keys(fields)],
								additionalProperties: false,
								properties: {
									id,
									...fields,
									trashed: { type: 'boolean' },
									meta: sealed(4096),
									orgMeta,
									history: {
										type: 'array',
										maxItems: 100,
										items: {
											type: 'object',
											required: [
												'data',
												'schemaVersion',
												'itemKeyVersion',
											],
											additionalProperties: false,
											properties: {
												data: fields.data,
												schemaVersion: version,
												itemKeyVersion: version,
											},
										},
									},
								},
							},
						},
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await importItems(userId, request.params.id, request.body.items);
			return reply
				.status(201)
				.send({ imported: request.body.items.length });
		}
	);

	fastify.get<{
		Params: { id: string };
		Querystring: { after?: string; limit: number };
	}>(
		'/api/v1/vaults/:id/history',
		{
			schema: {
				params: idParams,
				querystring: {
					type: 'object',
					additionalProperties: false,
					properties: {
						// History ids are v4 UUIDs, unlike the v7 ids of items.
						after: {
							type: 'string',
							pattern:
								'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
						},
						limit: {
							type: 'integer',
							minimum: 1,
							maximum: 500,
							default: 500,
						},
					},
				},
			},
		},
		async (request) => {
			const userId = await requireUnlockedUser(request);
			return exportHistory(
				userId,
				request.params.id,
				request.query.after,
				request.query.limit
			);
		}
	);

	fastify.put<{ Params: { id: string }; Body: Partial<Fields> }>(
		'/api/v1/items/:id',
		{
			bodyLimit: ITEM_BODY_LIMIT,
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['data', 'schemaVersion'],
					additionalProperties: false,
					// draft-07 spelling of dependentRequired, which this Ajv does not know
					dependencies: {
						itemKey: ['itemKeyVersion'],
						itemKeyVersion: ['itemKey'],
					},
					properties: fields,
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

	for (const [path, action] of [
		['trash', trash],
		['restore', restore],
	] as const) {
		fastify.post<{ Params: { id: string } }>(
			`/api/v1/items/:id/${path}`,
			{ schema: { params: idParams } },
			async (request, reply) => {
				const userId = await requireUnlockedUser(request);
				const revision = parseIfMatch(request.headers['if-match']);
				const result = await action(
					userId,
					request.params.id,
					revision
				);
				return withEtag(reply, result.revision).send(result);
			}
		);
	}

	fastify.post<{
		Params: { id: string };
		Body: Pick<Fields, 'itemKey' | 'itemKeyVersion' | 'vaultKeyVersion'> & {
			vaultId: string;
		};
	}>(
		'/api/v1/items/:id/move',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: [
						'vaultId',
						'itemKey',
						'itemKeyVersion',
						'vaultKeyVersion',
					],
					additionalProperties: false,
					properties: {
						vaultId: id,
						itemKey: fields.itemKey,
						itemKeyVersion: version,
						vaultKeyVersion: version,
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			const { attachmentQuotaPerOwnerBytes } = await getStorageLimits();
			const result = await authRequest.run(request, () =>
				move(
					userId,
					request.params.id,
					revision,
					request.body,
					attachmentQuotaPerOwnerBytes
				)
			);
			return withEtag(reply, result.revision).send(result);
		}
	);

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/items/:id',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const revision = parseIfMatch(request.headers['if-match']);
			await purge(userId, request.params.id, revision);
			return reply.status(204).send();
		}
	);

	fastify.get<{ Params: { id: string } }>(
		'/api/v1/items/:id/history',
		{ schema: { params: idParams } },
		async (request) => {
			const userId = await requireUnlockedUser(request);
			const rows = await history(userId, request.params.id);
			return rows.map((h) => ({
				revision: h.revision,
				itemKeyVersion: h.itemKeyVersion,
				schemaVersion: h.schemaVersion,
				data: h.data,
				createdAt: h.createdAt,
			}));
		}
	);

	fastify.put<{ Params: { id: string }; Body: { data: string } }>(
		'/api/v1/items/:id/meta',
		{
			schema: {
				params: idParams,
				body: {
					type: 'object',
					required: ['data'],
					additionalProperties: false,
					properties: { data: sealed(4096) },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			// Without the header no meta may exist yet (revision 0).
			const header = request.headers['if-match'];
			const result = await putMeta(
				userId,
				request.params.id,
				header === undefined ? 0 : parseIfMatch(header),
				request.body.data
			);
			return withEtag(reply, result.revision).send(result);
		}
	);

	fastify.put<{
		Params: { id: string };
		Body: { data: string; itemKeyVersion: number };
	}>(
		'/api/v1/items/:id/org-meta',
		{
			schema: {
				params: idParams,
				body: orgMeta,
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			// Without the header no org meta may exist yet (revision 0).
			const header = request.headers['if-match'];
			const result = await putOrgMeta(
				userId,
				request.params.id,
				header === undefined ? 0 : parseIfMatch(header),
				request.body
			);
			return withEtag(reply, result.revision).send(result);
		}
	);
};
