import { FastifyInstance } from 'fastify';
import { requireUnlockedUser } from 'services/AuthService';
import {
	create,
	history,
	purge,
	restore,
	trash,
	update,
} from 'services/ItemService';
import { putMeta } from 'services/FolderService';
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

const fields = {
	itemKey: sealed(512),
	itemKeyVersion: version,
	vaultKeyVersion: version,
	schemaVersion: version,
	data: sealed(ITEM_DATA_MAX),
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
};
