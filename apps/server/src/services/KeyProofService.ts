import {
	createHash,
	createPublicKey,
	diffieHellman,
	generateKeyPairSync,
	hkdfSync,
	KeyObject,
	randomBytes,
	timingSafeEqual,
} from 'node:crypto';
import prisma from 'database';
import { ErrorCodes } from 'utils/ErrorCodes';
import { noteProofFailure } from 'services/SecurityMailService';
import { fromBase64, HttpError } from 'utils/http';

const CHALLENGE_MS = 2 * 60 * 1000;

const x25519Public = (raw: Uint8Array) =>
	createPublicKey({
		key: {
			kty: 'OKP',
			crv: 'X25519',
			x: Buffer.from(raw).toString('base64url'),
		},
		format: 'jwk',
	});

/// tag = HKDF-SHA256(X25519(serverPrivate, userPublic), salt = nonce,
/// info = "wirevault/proof/v1" || serverPublic || userPublic, 32). The user
/// side computes the same secret as X25519(userPrivate, serverPublic). Throws
/// when the key is of low order (Node rejects an all-zero shared secret).
export function proofTag(
	serverPrivate: KeyObject,
	userPublic: Uint8Array,
	serverPublic: Uint8Array,
	nonce: Uint8Array
): Buffer {
	const shared = diffieHellman({
		privateKey: serverPrivate,
		publicKey: x25519Public(userPublic),
	});
	const info = Buffer.concat([
		Buffer.from('wirevault/proof/v1'),
		serverPublic,
		userPublic,
	]);
	return Buffer.from(hkdfSync('sha256', shared, nonce, info, 32));
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();
const failed = () => new HttpError(403, ErrorCodes.KEY_PROOF_FAILED);

/// Hands out a challenge only a holder of the user's private key can answer.
/// The ephemeral private key is dropped here, so the server keeps no secret
/// that opens a wrap.
export async function createChallenge(userId: string, sessionId: string) {
	const key = await prisma.userKeys.findUnique({ where: { userId } });
	if (!key) throw new HttpError(404, ErrorCodes.KEY_NOT_FOUND);
	await prisma.keyChallenge.deleteMany({
		where: { expiresAt: { lt: new Date() } },
	});
	const { privateKey, publicKey } = generateKeyPairSync('x25519');
	const serverPublic = Buffer.from(
		publicKey.export({ format: 'jwk' }).x as string,
		'base64url'
	);
	const nonce = randomBytes(32);
	let tag: Buffer;
	try {
		tag = proofTag(privateKey, key.publicKey, serverPublic, nonce);
	} catch {
		throw failed();
	}
	const { id } = await prisma.keyChallenge.create({
		data: {
			sessionId,
			tagHash: new Uint8Array(sha256(tag)),
			keyId: key.keyId,
			expiresAt: new Date(Date.now() + CHALLENGE_MS),
		},
	});
	return { id, serverPublicKey: serverPublic, nonce };
}

/// Checks the tag of challenge `id` of `sessionId` and deletes it; the key
/// id it was made for (403 K-PF for a wrong, expired or foreign one). Only
/// its own session consumes it: a foreign verify leaves it in place.
export async function consumeChallenge(
	sessionId: string,
	id: string,
	tagBase64: string
) {
	const tag = fromBase64(tagBase64, 'tag', 32);
	try {
		return await consume(sessionId, id, tag);
	} catch (error) {
		if (
			error instanceof HttpError &&
			error.code === ErrorCodes.KEY_PROOF_FAILED
		) {
			const owner = await prisma.session.findUnique({
				where: { id: sessionId },
				select: { userId: true },
			});
			if (owner) await noteProofFailure(owner.userId);
		}
		throw error;
	}
}

async function consume(sessionId: string, id: string, tag: Uint8Array) {
	const challenge = await prisma.keyChallenge.findUnique({ where: { id } });
	if (!challenge) throw failed();
	const { count } = await prisma.keyChallenge.deleteMany({
		where: { id, sessionId },
	});
	if (
		count !== 1 ||
		challenge.expiresAt.getTime() < Date.now() ||
		!timingSafeEqual(sha256(tag), challenge.tagHash)
	) {
		throw failed();
	}
	return challenge.keyId;
}

/// Checks the tag; the challenge is single use, whatever the outcome, but only its own
/// session consumes it: a foreign verify leaves it in place. The proof names
/// the key id of the challenge; a challenge for a key that is no longer the
/// active one fails (K-PF), and `requireUnlockedUser` checks the id again,
/// for a key switch that commits after this check.
export async function verifyProof(
	userId: string,
	sessionId: string,
	id: string,
	tagBase64: string
) {
	const keyId = await consumeChallenge(sessionId, id, tagBase64);
	// The shared lock waits for a key switch in flight; one that starts
	// later deletes this proof after the commit.
	await prisma.$transaction(async (tx) => {
		const [key] = await tx.$queryRaw<{ keyId: number }[]>`
			SELECT keyId FROM UserKeys WHERE userId = ${userId} LOCK IN SHARE MODE`;
		if (key?.keyId !== keyId) throw failed();
		// One statement: Prisma's upsert on MySQL reads, then inserts, so
		// parallel proofs of one session (popup and background at unlock)
		// failed with P2002.
		await tx.$executeRaw`
			INSERT INTO SessionKeyProof (sessionId, verifiedAt, keyId)
			VALUES (${sessionId}, ${new Date()}, ${keyId})
			ON DUPLICATE KEY UPDATE verifiedAt = VALUES(verifiedAt), keyId = VALUES(keyId)`;
	});
}

/// The account key id the session has proven, while it is still the active
/// key, else null. An account without keys has none to prove (and cannot get
/// a proof): its proof counts as it is. One statement, so that the proof and
/// the active key come from the same snapshot.
export async function provenKeyId(
	userId: string,
	sessionId: string
): Promise<number | null> {
	const [proof] = await prisma.$queryRaw<
		{ keyId: number; activeKeyId: number | null }[]
	>`
		SELECT p.keyId, k.keyId AS activeKeyId FROM SessionKeyProof p
		LEFT JOIN UserKeys k ON k.userId = ${userId}
		WHERE p.sessionId = ${sessionId}`;
	if (
		!proof ||
		(proof.activeKeyId !== null && proof.keyId !== proof.activeKeyId)
	)
		return null;
	return proof.keyId;
}
