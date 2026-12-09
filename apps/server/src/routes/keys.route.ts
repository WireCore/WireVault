import { FastifyInstance } from 'fastify';
import {
	requireFreshUser,
	requireUnlockedUser,
	requireUser,
	session,
} from 'services/AuthService';
import { createChallenge, verifyProof } from 'services/KeyProofService';
import {
	createKeys,
	getKeys,
	markRecoveryUsed,
	replacePassword,
	replaceRecovery,
	Wrap,
} from 'services/KeyService';
import { toBase64 } from 'utils/http';

const wrap = {
	type: 'object',
	required: ['kdfSalt', 'kdfParams', 'envelope'],
	additionalProperties: false,
	properties: {
		kdfSalt: { type: 'string', maxLength: 64 },
		kdfParams: {
			type: 'object',
			required: ['m', 't', 'p'],
			additionalProperties: false,
			properties: {
				m: { type: 'integer' },
				t: { type: 'integer' },
				p: { type: 'integer' },
			},
		},
		envelope: {
			type: 'string',
			maxLength: 512,
			pattern: '^wv1\\.xc20p\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$',
		},
	},
};

const recovery = {
	type: 'array',
	minItems: 8,
	maxItems: 8,
	items: {
		...wrap,
		required: [...wrap.required, 'label'],
		properties: {
			...wrap.properties,
			label: { type: 'string', minLength: 1, maxLength: 16 },
		},
	},
};

/// Only public keys and ciphertext pass through here; the server holds no
/// secret that opens a wrap.
export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/keys/me', async (request) => {
		const { key, wraps } = await getKeys(await requireUser(request));
		return {
			keyId: key.keyId,
			algorithm: key.algorithm,
			publicKey: toBase64(key.publicKey),
			wraps: wraps.map((w) => ({
				id: w.id,
				type: w.type,
				label: w.label,
				kdfSalt: toBase64(w.kdfSalt),
				kdfParams: w.kdfParams,
				envelope: w.envelope,
				usedAt: w.usedAt,
			})),
		};
	});

	fastify.post<{
		Body: { publicKey: string; password: Wrap; recovery: Wrap[] };
	}>(
		'/api/v1/keys/me',
		{
			schema: {
				body: {
					type: 'object',
					required: ['publicKey', 'password', 'recovery'],
					additionalProperties: false,
					properties: {
						publicKey: { type: 'string', maxLength: 64 },
						password: wrap,
						recovery,
					},
				},
			},
		},
		async (request, reply) => {
			const userId = await requireUser(request);
			const { publicKey, password, recovery } = request.body;
			await createKeys(userId, publicKey, password, recovery);
			return reply.status(201).send();
		}
	);

	fastify.put<{ Body: { password: Wrap } }>(
		'/api/v1/keys/me/password',
		{
			schema: {
				body: {
					type: 'object',
					required: ['password'],
					additionalProperties: false,
					properties: { password: wrap },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			await requireUnlockedUser(request);
			await replacePassword(userId, request.body.password);
			return reply.status(204).send();
		}
	);

	fastify.put<{ Body: { recovery: Wrap[] } }>(
		'/api/v1/keys/me/recovery',
		{
			schema: {
				body: {
					type: 'object',
					required: ['recovery'],
					additionalProperties: false,
					properties: { recovery },
				},
			},
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			await requireUnlockedUser(request);
			await replaceRecovery(userId, request.body.recovery);
			return reply.status(204).send();
		}
	);

	fastify.post<{ Params: { id: string } }>(
		'/api/v1/keys/me/recovery/:id/used',
		async (request, reply) => {
			const userId = await requireUnlockedUser(request);
			await markRecoveryUsed(userId, request.params.id);
			return reply.status(204).send();
		}
	);

	fastify.post('/api/v1/keys/me/proof/challenge', async (request, reply) => {
		const { user, session: current } = await session(request);
		const { id, serverPublicKey, nonce } = await createChallenge(
			user.id,
			current.id
		);
		return reply.status(201).send({
			id,
			serverPublicKey: toBase64(serverPublicKey),
			nonce: toBase64(nonce),
		});
	});

	fastify.post<{ Body: { id: string; tag: string } }>(
		'/api/v1/keys/me/proof',
		{
			schema: {
				body: {
					type: 'object',
					required: ['id', 'tag'],
					additionalProperties: false,
					properties: {
						id: { type: 'string', maxLength: 64 },
						tag: { type: 'string', maxLength: 64 },
					},
				},
			},
		},
		async (request, reply) => {
			const { session: current } = await session(request);
			await verifyProof(current.id, request.body.id, request.body.tag);
			return reply.status(204).send();
		}
	);
};
