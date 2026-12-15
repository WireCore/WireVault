import type { Readable } from 'node:stream';
import { normalizeIP } from '@fastify/rate-limit';
import { FastifyInstance, FastifyRequest } from 'fastify';
import { assertUploadLength, isBlobId } from 'lib/storage';
import { sealedSize } from 'services/AttachmentService';
import { authRequest } from 'services/AuditService';
import { info as requestInfo, submit } from 'services/SendRequestService';
import { content, gone, info, open } from 'services/SendService';
import { getStorageLimits } from 'services/StorageService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';
import { sealed, wrapped } from 'utils/schemas';
import { assertSealedLength } from './send.route';

/// The routes without a session: a Send's recipient and a request's
/// submitter. Every unavailable case is the same `404 SN-GONE`; an id that
/// is no UUIDv4 is one of them.

type Params = { id: string };

/// Ids are UUIDv4; anything else is simply not there.
const known = (...ids: string[]) => {
	if (!ids.every(isBlobId)) throw gone();
};

const minute = 60_000;

/// The key of the proof limit: the address (IPv6 by its /64, as the plugin's
/// own keys) and the Send.
/// A submission becomes an attachment at intake: it may be no larger than
/// either limit, or the requester could never take it in.
const submissionMax = (limits: {
	sendMaxFileBytes: number;
	attachmentMaxFileBytes: number;
}) => Math.min(limits.sendMaxFileBytes, limits.attachmentMaxFileBytes);

export const proofKey = (request: Pick<FastifyRequest, 'ip' | 'params'>) =>
	`${normalizeIP(request.ip)}|${(request.params as Params).id}`;

export default (fastify: FastifyInstance) => {
	fastify.register(async (scoped) => {
		// One counter per address for all reads and one for all writes (each
		// `rateLimit()` handler keeps its own store), instead of the global
		// limit.
		const reads = scoped.rateLimit({ max: 30, timeWindow: minute });
		const writes = scoped.rateLimit({ max: 10, timeWindow: minute });
		// Proofs are tried per address and Send. A second `rateLimit()`
		// handler on the same request would be skipped, hence the check.
		const proofLimit = scoped.createRateLimit({
			max: 10,
			timeWindow: minute,
			keyGenerator: proofKey,
		});
		const proofs = async (request: FastifyRequest) => {
			const limit = await proofLimit(request);
			if (!limit.isAllowed && limit.isExceeded) {
				throw new HttpError(
					429,
					ErrorCodes.RATE_LIMITED,
					`Too many requests, retry in ${limit.ttlInSeconds} seconds`
				);
			}
		};
		const config = { rateLimit: false } as const;

		scoped.addHook('onSend', async (_request, reply) => {
			reply.header('cache-control', 'no-store');
			reply.header('referrer-policy', 'no-referrer');
		});

		scoped.get<{ Params: Params }>(
			'/api/v1/public/send/:id/info',
			{ config, onRequest: reads },
			async (request) => {
				known(request.params.id);
				return info(request.params.id);
			}
		);

		scoped.post<{ Params: Params; Body: { proof?: string } }>(
			'/api/v1/public/send/:id/open',
			{
				config,
				onRequest: [reads, proofs],
				bodyLimit: 1024,
				schema: {
					body: {
						type: 'object',
						properties: {
							proof: { type: 'string', maxLength: 64 },
						},
					},
				},
			},
			async (request) => {
				known(request.params.id);
				return authRequest.run(request, () =>
					open(request.params.id, request.body.proof)
				);
			}
		);

		scoped.get<{ Params: Params; Querystring: { token?: string } }>(
			'/api/v1/public/send/:id/content',
			{ config, onRequest: reads },
			async (request, reply) => {
				known(request.params.id);
				const { size, stream, done } = await content(
					request.params.id,
					String(request.query.token ?? '')
				);
				// Ended or aborted: the token is spent either way.
				stream.once(
					'close',
					() =>
						void done().catch((error: unknown) =>
							request.log.warn(error, 'send cleanup failed')
						)
				);
				return reply
					.header('content-length', size)
					.type('application/octet-stream')
					.send(stream);
			}
		);

		scoped.get<{ Params: Params }>(
			'/api/v1/public/request/:id/info',
			{ config, onRequest: reads },
			async (request) => {
				known(request.params.id);
				return requestInfo(
					request.params.id,
					submissionMax(await getStorageLimits())
				);
			}
		);

		// The submission upload: the sealed stream, never buffered, its size
		// checked before the body is read (as attachments).
		scoped.register(async (upload) => {
			upload.removeAllContentTypeParsers();
			upload.addContentTypeParser(
				'application/octet-stream',
				(_request, payload, done) => done(null, payload)
			);
			upload.put<{
				Params: Params & { submissionId: string };
				Headers: {
					'x-wirevault-submission-key': string;
					'x-wirevault-submission-meta': string;
				};
				Body: Readable;
			}>(
				'/api/v1/public/request/:id/submissions/:submissionId',
				{
					config,
					onRequest: writes,
					schema: {
						headers: {
							type: 'object',
							required: [
								'x-wirevault-submission-key',
								'x-wirevault-submission-meta',
							],
							properties: {
								'x-wirevault-submission-key': wrapped,
								'x-wirevault-submission-meta': sealed(2048),
							},
						},
					},
				},
				async (request, reply) => {
					const limits = await getStorageLimits();
					const length = assertUploadLength(
						request,
						sealedSize(submissionMax(limits))
					);
					assertSealedLength(length);
					const { id, submissionId } = request.params;
					known(id, submissionId);
					const { created, submission } = await authRequest.run(
						request,
						() =>
							submit(id, submissionId, {
								key: request.headers[
									'x-wirevault-submission-key'
								],
								meta: request.headers[
									'x-wirevault-submission-meta'
								],
								length,
								body: request.body,
								quota: limits.sendQuotaPerAccountBytes,
							})
					);
					return reply.status(created ? 201 : 200).send({
						id: submission.id,
						size: submission.size,
						createdAt: submission.createdAt,
					});
				}
			);
		});
	});
};
