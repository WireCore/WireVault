import type { Readable } from 'node:stream';
import { FastifyInstance } from 'fastify';
import { assertUploadLength } from 'lib/storage';
import { sealedSize } from 'services/AttachmentService';
import { authRequest } from 'services/AuditService';
import { requireUnlockedUser } from 'services/AuthService';
import { assertKdfParams } from 'services/KeyService';
import {
	acknowledge,
	create as createRequest,
	download,
	list as listRequests,
	listSubmissions,
	remove as removeRequest,
} from 'services/SendRequestService';
import { create, list, remove } from 'services/SendService';
import { getStorageLimits } from 'services/StorageService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { fromBase64, HttpError } from 'utils/http';
import { id, id4, sealed } from 'utils/schemas';

/// The signed-in side of Send and Reverse Send: the account's Sends and
/// requests (`routes/publicSend.route.ts` is the side without a session).

const MiB = 1024 * 1024;
/// The smallest sealed stream: one empty block (nonce and tag).
export const MIN_BYTES = 40;

const idParams = {
	type: 'object',
	required: ['id'],
	properties: { id: id4 },
};
const submissionParams = {
	type: 'object',
	required: ['id', 'submissionId'],
	properties: { id: id4, submissionId: id4 },
};
const text = (maxLength: number) => ({ type: 'string', maxLength });

/// 400 V-IP for a date that does not parse.
export function parseDate(value: string, field: string) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			`${field} must be a date`
		);
	}
	return date;
}

/// The smallest stored stream is one empty block.
export function assertSealedLength(length: number) {
	if (length < MIN_BYTES) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'not a sealed file'
		);
	}
}

type SendHeaders = {
	'x-wirevault-send-kind': 'text' | 'file';
	'x-wirevault-send-meta': string;
	'x-wirevault-send-owner-meta'?: string;
	'x-wirevault-send-expires-at': string;
	'x-wirevault-send-max-views'?: number;
	'x-wirevault-send-hide-sender'?: boolean;
	'x-wirevault-send-kdf-salt'?: string;
	'x-wirevault-send-kdf-params'?: string;
	'x-wirevault-send-proof'?: string;
};

/// The password headers: all three or none.
function password(headers: SendHeaders) {
	const salt = headers['x-wirevault-send-kdf-salt'];
	const params = headers['x-wirevault-send-kdf-params'];
	const proof = headers['x-wirevault-send-proof'];
	if (salt === undefined && params === undefined && proof === undefined) {
		return null;
	}
	if (salt === undefined || params === undefined || proof === undefined) {
		throw new HttpError(
			400,
			ErrorCodes.INVALID_PAYLOAD,
			'kdf salt, kdf params and proof go together'
		);
	}
	const [m, t, p] = params.split(',').map(Number);
	const kdfParams = { m, t, p };
	assertKdfParams(kdfParams);
	return {
		kdfSalt: fromBase64(salt, 'kdf salt', 16),
		kdfParams,
		proof: fromBase64(proof, 'proof', 32),
	};
}

export default (fastify: FastifyInstance) => {
	// Encapsulated: the stream parser applies to the upload only (as for
	// attachments: any other type is 415 before anything runs).
	fastify.register(async (scoped) => {
		scoped.removeAllContentTypeParsers();
		scoped.addContentTypeParser(
			'application/octet-stream',
			(_request, payload, done) => done(null, payload)
		);

		scoped.put<{
			Params: { id: string };
			Headers: SendHeaders;
			Body: Readable;
		}>(
			'/api/v1/sends/:id',
			{
				schema: {
					params: idParams,
					headers: {
						type: 'object',
						required: [
							'x-wirevault-send-kind',
							'x-wirevault-send-meta',
							'x-wirevault-send-expires-at',
						],
						properties: {
							'x-wirevault-send-kind': {
								type: 'string',
								enum: ['text', 'file'],
							},
							'x-wirevault-send-meta': sealed(2048),
							'x-wirevault-send-owner-meta': sealed(2048),
							'x-wirevault-send-expires-at': text(40),
							'x-wirevault-send-max-views': {
								type: 'integer',
								minimum: 1,
								maximum: 1000,
							},
							'x-wirevault-send-hide-sender': { type: 'boolean' },
							'x-wirevault-send-kdf-salt': text(64),
							'x-wirevault-send-kdf-params': {
								type: 'string',
								pattern: '^\\d{1,7},\\d{1,3},\\d{1,3}$',
							},
							'x-wirevault-send-proof': text(64),
						},
					},
				},
			},
			async (request, reply) => {
				const userId = await requireUnlockedUser(request);
				const { headers } = request;
				const kind = headers['x-wirevault-send-kind'];
				const limits = await getStorageLimits();
				// A text is one block.
				const length = assertUploadLength(
					request,
					sealedSize(kind === 'text' ? MiB : limits.sendMaxFileBytes)
				);
				assertSealedLength(length);
				const { created, send } = await authRequest.run(request, () =>
					create(userId, request.params.id, {
						kind,
						meta: headers['x-wirevault-send-meta'],
						ownerMeta:
							headers['x-wirevault-send-owner-meta'] ?? null,
						expiresAt: parseDate(
							headers['x-wirevault-send-expires-at'],
							'expiresAt'
						),
						maxViews: headers['x-wirevault-send-max-views'] ?? null,
						hideSender:
							headers['x-wirevault-send-hide-sender'] ?? false,
						password: password(headers),
						length,
						body: request.body,
						quota: limits.sendQuotaPerAccountBytes,
					})
				);
				// 200: a retry of an upload that went through.
				return reply.status(created ? 201 : 200).send(send);
			}
		);
	});

	fastify.get('/api/v1/sends', async (request) =>
		list(await requireUnlockedUser(request))
	);

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/sends/:id',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				remove(userId, request.params.id)
			);
			return reply.status(204).send();
		}
	);

	fastify.post<{
		Body: {
			id: string;
			vaultId: string;
			privateKey: string;
			ownerMeta?: string;
			publicKeyHash: string;
			expiresAt: string;
			maxSubmissions?: number;
		};
	}>(
		'/api/v1/send-requests',
		{
			schema: {
				body: {
					type: 'object',
					required: [
						'id',
						'vaultId',
						'privateKey',
						'publicKeyHash',
						'expiresAt',
					],
					properties: {
						id: id4,
						vaultId: id,
						privateKey: sealed(512),
						ownerMeta: sealed(2048),
						publicKeyHash: text(64),
						expiresAt: text(40),
						maxSubmissions: {
							type: 'integer',
							minimum: 1,
							maximum: 20,
						},
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { body } = request;
			const created = await authRequest.run(request, () =>
				createRequest(userId, {
					id: body.id,
					vaultId: body.vaultId,
					privateKey: body.privateKey,
					ownerMeta: body.ownerMeta ?? null,
					publicKeyHash: fromBase64(
						body.publicKeyHash,
						'publicKeyHash',
						32
					),
					expiresAt: parseDate(body.expiresAt, 'expiresAt'),
					maxSubmissions: body.maxSubmissions ?? 1,
				})
			);
			return reply.status(201).send(created);
		}
	);

	fastify.get('/api/v1/send-requests', async (request) =>
		listRequests(await requireUnlockedUser(request))
	);

	fastify.delete<{ Params: { id: string } }>(
		'/api/v1/send-requests/:id',
		{ schema: { params: idParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				removeRequest(userId, request.params.id)
			);
			return reply.status(204).send();
		}
	);

	fastify.get<{ Params: { id: string } }>(
		'/api/v1/send-requests/:id/submissions',
		{ schema: { params: idParams } },
		async (request) =>
			listSubmissions(
				await requireUnlockedUser(request),
				request.params.id
			)
	);

	fastify.get<{ Params: { id: string; submissionId: string } }>(
		'/api/v1/send-requests/:id/submissions/:submissionId',
		{ schema: { params: submissionParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			const { size, stream } = await download(
				userId,
				request.params.id,
				request.params.submissionId
			);
			return reply
				.header('content-length', size)
				.type('application/octet-stream')
				.send(stream);
		}
	);

	// Acknowledge: the client made the vault item from it.
	fastify.delete<{ Params: { id: string; submissionId: string } }>(
		'/api/v1/send-requests/:id/submissions/:submissionId',
		{ schema: { params: submissionParams } },
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await authRequest.run(request, () =>
				acknowledge(
					userId,
					request.params.id,
					request.params.submissionId
				)
			);
			return reply.status(204).send();
		}
	);
};
