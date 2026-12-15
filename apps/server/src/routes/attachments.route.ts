import type { Readable } from 'node:stream';
import { FastifyInstance } from 'fastify';
import { assertUploadLength } from 'lib/storage';
import { authRequest } from 'services/AuditService';
import { requireUnlockedUser } from 'services/AuthService';
import {
	download,
	remove,
	sealedSize,
	upload,
} from 'services/AttachmentService';
import { getStorageLimits } from 'services/StorageService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { id, sealed, version } from 'utils/schemas';

type Params = { itemId: string; attachmentId: string };

const PATH = '/api/v1/items/:itemId/attachments/:attachmentId';
const params = {
	type: 'object',
	required: ['itemId', 'attachmentId'],
	properties: { itemId: id, attachmentId: id },
};
/// The smallest sealed file: one empty block (nonce and tag).
const MIN_BYTES = 40;

export default (fastify: FastifyInstance) => {
	// Encapsulated: the stream parser applies to the upload only.
	fastify.register(async (scoped) => {
		// The body is the sealed file, passed on as a stream and never
		// buffered: `assertUploadLength` checks it before it is read. No
		// JSON or text parser: any other type is 415 before anything runs.
		scoped.removeAllContentTypeParsers();
		scoped.addContentTypeParser(
			'application/octet-stream',
			(_request, payload, done) => done(null, payload)
		);

		scoped.put<{
			Params: Params;
			Headers: {
				'x-wirevault-attachment-meta': string;
				'x-wirevault-item-key-version': number;
			};
			Body: Readable;
		}>(
			PATH,
			{
				schema: {
					params,
					headers: {
						type: 'object',
						required: [
							'x-wirevault-attachment-meta',
							'x-wirevault-item-key-version',
						],
						properties: {
							'x-wirevault-attachment-meta': sealed(2048),
							'x-wirevault-item-key-version': version,
						},
					},
				},
			},
			async (request, reply) => {
				const userId = await requireUnlockedUser(request);
				const limits = await getStorageLimits();
				const length = assertUploadLength(
					request,
					sealedSize(limits.attachmentMaxFileBytes)
				);
				if (length < MIN_BYTES) {
					throw new HttpError(
						400,
						ErrorCodes.INVALID_PAYLOAD,
						'not a sealed file'
					);
				}
				const { itemId, attachmentId } = request.params;
				const { created, attachment } = await authRequest.run(
					request,
					() =>
						upload(userId, itemId, attachmentId, {
							meta: request.headers[
								'x-wirevault-attachment-meta'
							],
							itemKeyVersion:
								request.headers['x-wirevault-item-key-version'],
							length,
							body: request.body,
							quota: limits.attachmentQuotaPerOwnerBytes,
						})
				);
				// 200: a retry of an upload that went through.
				return reply.status(created ? 201 : 200).send(attachment);
			}
		);
	});

	fastify.get<{ Params: Params }>(
		PATH,
		{ schema: { params } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { size, stream } = await download(
				userId,
				request.params.itemId,
				request.params.attachmentId
			);
			return reply
				.header('content-length', size)
				.type('application/octet-stream')
				.send(stream);
		}
	);

	fastify.delete<{ Params: Params }>(
		PATH,
		{ schema: { params } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				remove(
					userId,
					request.params.itemId,
					request.params.attachmentId
				)
			);
			return reply.status(204).send();
		}
	);
};
