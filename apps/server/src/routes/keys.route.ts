import { FastifyInstance } from 'fastify';
import { authRequest } from 'services/AuditService';
import {
	requireFreshUser,
	requireUnlocked,
	requireUnlockedUser,
	requireUser,
	session,
	userOrIp,
} from 'services/AuthService';
import { createChallenge, verifyProof } from 'services/KeyProofService';
import {
	cancelPending,
	createKeys,
	getKeys,
	markRecoveryUsed,
	replacePassword,
	replaceRecovery,
	setPending,
	Wrap,
} from 'services/KeyService';
import { recoveryOrgs } from 'services/RecoveryService';
import { toBase64 } from 'utils/http';
import { version, wrapped } from 'utils/schemas';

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

const wrapDto = (w: {
	id: string;
	type: string;
	label: string | null;
	kdfSalt: Uint8Array;
	kdfParams: unknown;
	envelope: string;
	usedAt: Date | null;
}) => ({
	id: w.id,
	type: w.type,
	label: w.label,
	kdfSalt: toBase64(w.kdfSalt),
	kdfParams: w.kdfParams,
	envelope: w.envelope,
	usedAt: w.usedAt,
});

/// Only public keys and ciphertext pass through here; the server holds no
/// secret that opens a wrap.
export default (fastify: FastifyInstance) => {
	fastify.get('/api/v1/keys/me', async (request) => {
		const { key, wraps, pending, sealed } = await getKeys(
			await requireUser(request)
		);
		return {
			keyId: key.keyId,
			algorithm: key.algorithm,
			publicKey: toBase64(key.publicKey),
			dataKeyWrap: key.dataKeyWrap,
			wraps: wraps.map(wrapDto),
			pending: pending && {
				keyId: pending.keyId,
				publicKey: toBase64(pending.publicKey),
				createdAt: pending.createdAt,
			},
			sealed: sealed.map((k) => ({
				keyId: k.keyId,
				publicKey: toBase64(k.publicKey),
				dataKeyWrap: k.dataKeyWrap,
				createdAt: k.createdAt,
				wraps: k.wraps.map(wrapDto),
			})),
		};
	});

	// A pending key for an account recovery: the login password suffices
	// (the member lost the active key), a mail tells the account's owner.
	fastify.put<{
		Body: {
			keyId: number;
			publicKey: string;
			password: Wrap;
			recovery: Wrap[];
			dataKeyWrap: string;
		};
	}>(
		'/api/v1/keys/me/pending',
		{
			schema: {
				body: {
					type: 'object',
					required: [
						'keyId',
						'publicKey',
						'password',
						'recovery',
						'dataKeyWrap',
					],
					additionalProperties: false,
					properties: {
						keyId: version,
						publicKey: { type: 'string', maxLength: 64 },
						password: wrap,
						recovery,
						dataKeyWrap: wrapped,
					},
				},
			},
			config: {
				rateLimit: {
					max: 5,
					timeWindow: '1 minute',
					keyGenerator: userOrIp,
				},
			},
		},
		async (request, reply) => {
			const userId = await requireFreshUser(request);
			await authRequest.run(request, () =>
				setPending(userId, request.body)
			);
			return reply.status(201).send();
		}
	);

	// With the proof of the active key: whoever set up the pending key
	// without it cannot keep the owner from cancelling.
	fastify.delete('/api/v1/keys/me/pending', async (request, reply) => {
		const userId = await requireUnlockedUser(request);
		await authRequest.run(request, () => cancelPending(userId));
		return reply.status(204).send();
	});

	fastify.get('/api/v1/keys/me/recovery-orgs', async (request) =>
		recoveryOrgs(await requireUser(request))
	);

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
			const { keyId } = await requireUnlocked(request);
			await replacePassword(userId, keyId, request.body.password);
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
			const { keyId } = await requireUnlocked(request);
			await replaceRecovery(userId, keyId, request.body.recovery);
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
			const { user, session: current } = await session(request);
			await verifyProof(
				user.id,
				current.id,
				request.body.id,
				request.body.tag
			);
			return reply.status(204).send();
		}
	);
};
