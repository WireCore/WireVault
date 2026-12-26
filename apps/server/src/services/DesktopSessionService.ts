import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import prisma from 'database';
import type { ClientKind } from 'lib/clientSession';
import { createClientSession } from 'services/ClientSessionService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// How long a connect code can be exchanged.
const CODE_MS = 60_000;

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/// A one-time code for the desktop app, the CLI or the mobile app (`kind`), bound to its
/// PKCE `challenge` (the base64url SHA-256 of its verifier). Only the code's
/// hash is stored, with the kind; the code itself is in this answer only.
/// Expired codes go first.
export async function createDesktopCode(
	userId: string,
	challenge: string,
	kind: Extract<ClientKind, 'desktop' | 'cli' | 'mobile'>
) {
	const code = randomBytes(32).toString('base64url');
	await prisma.desktopConnectCode.deleteMany({
		where: { expiresAt: { lt: new Date() } },
	});
	await prisma.desktopConnectCode.create({
		data: {
			codeHash: sha256(code),
			challenge,
			kind,
			userId,
			expiresAt: new Date(Date.now() + CODE_MS),
		},
	});
	return { code };
}

/// The session of the code's kind for `code` and its PKCE `verifier`. The code is
/// gone after this call whatever the outcome, so a wrong verifier burns it;
/// unknown, expired, used and wrong all give the same 400 DC-CODE.
export async function exchangeDesktopCode(
	code: string,
	verifier: string,
	request: FastifyRequest
) {
	const codeHash = sha256(code);
	const found = await prisma.$transaction(async (tx) => {
		// Two exchanges of one code: the second waits here and finds nothing.
		const [row] = await tx.$queryRaw<
			{
				id: string;
				challenge: string;
				kind: 'desktop' | 'cli' | 'mobile';
				userId: string;
				expiresAt: Date;
			}[]
		>`SELECT id, challenge, kind, userId, expiresAt FROM DesktopConnectCode
			WHERE codeHash = ${codeHash} FOR UPDATE`;
		if (row) {
			await tx.desktopConnectCode.delete({ where: { id: row.id } });
		}
		return row;
	});
	const expected = Buffer.from(found?.challenge ?? '');
	const actual = Buffer.from(sha256(verifier).toString('base64url'));
	if (
		!found ||
		new Date(found.expiresAt).getTime() <= Date.now() ||
		expected.length !== actual.length ||
		!timingSafeEqual(expected, actual)
	) {
		throw new HttpError(400, ErrorCodes.DESKTOP_CODE);
	}
	// The kind chosen with the code: the exchange cannot change it.
	const session = await createClientSession(
		found.userId,
		request,
		found.kind
	);
	if (found.kind === 'cli') return session;
	// The desktop and mobile apps name the account on their unlock screens;
	// their tokens cannot ask /api/auth.
	const user = await prisma.user.findUniqueOrThrow({
		where: { id: found.userId },
		select: { name: true, email: true },
	});
	return { ...session, ...user };
}
