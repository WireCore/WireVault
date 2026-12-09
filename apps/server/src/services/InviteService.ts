import { createHash, randomBytes } from 'node:crypto';
import prisma from 'database';
import type { Prisma } from '../generated/prisma/client';
import { INVITE_TTL_HOURS, PUBLIC_URL, SMTP_HOST } from 'globals';
import { sendTemplatedMail } from 'lib/mails';
import { toLocale } from 'lib/locale';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

type Tx = Prisma.TransactionClient;

/// Only this hash is stored; whoever reads the database cannot build a link.
export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

/// Creates an invitation. With an address and a configured mail server the
/// link is mailed as well; the link is always part of the result, so that an
/// instance without mail (or with a failing one) still has a way to hand it on.
export async function create(createdBy: string, email?: string) {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3_600_000);
	const invite = await prisma.instanceInvite.create({
		data: {
			tokenHash: hashToken(token),
			email: email?.toLowerCase(),
			createdById: createdBy,
			expiresAt,
		},
	});
	const link = `${(PUBLIC_URL ?? '').replace(/\/+$/, '')}/register?invite=${token}`;

	let mailed = false;
	if (email && SMTP_HOST) {
		const inviter = await prisma.user.findUnique({
			where: { id: createdBy },
			select: { locale: true },
		});
		try {
			await sendTemplatedMail(
				'invitation',
				email,
				toLocale(inviter?.locale) ?? 'en',
				{ invitelink: link }
			);
			mailed = true;
		} catch {
			// The invitation exists; the caller hands the link on.
		}
	}
	return { id: invite.id, link, expiresAt, mailed };
}

/// Burns the invitation for `email` inside the registration transaction.
/// Unknown, expired and used all look the same to the caller (`I-IV`).
export async function consume(
	token: string,
	email: string,
	tx: Tx
): Promise<void> {
	const tokenHash = hashToken(token);
	const invite = await tx.instanceInvite.findUnique({ where: { tokenHash } });
	if (!invite || invite.usedAt || invite.expiresAt.getTime() <= Date.now()) {
		throw new HttpError(403, ErrorCodes.INVITE_INVALID);
	}
	if (invite.email && invite.email.toLowerCase() !== email.toLowerCase()) {
		throw new HttpError(403, ErrorCodes.INVITE_EMAIL_MISMATCH);
	}
	// Guarded again by the condition: at most one caller flips `usedAt`.
	const claimed = await tx.instanceInvite.updateMany({
		where: { id: invite.id, usedAt: null },
		data: { usedAt: new Date() },
	});
	if (claimed.count !== 1) {
		throw new HttpError(403, ErrorCodes.INVITE_INVALID);
	}
}

/// Records which account used the invitation that `consume` just burned.
export async function attachUser(token: string, userId: string, tx: Tx) {
	await tx.instanceInvite.updateMany({
		where: { tokenHash: hashToken(token), usedById: null },
		data: { usedById: userId },
	});
}

/// An organisation invitation counts as an invitation to register: it must be
/// pending, unexpired and for `email`. It is only checked here, never used
/// up; the account accepts it afterwards with its keys.
export async function checkOrgInvitation(
	id: string,
	email: string,
	db: Tx
): Promise<void> {
	const invitation = await db.invitation.findUnique({ where: { id } });
	if (
		!invitation ||
		invitation.status !== 'pending' ||
		invitation.expiresAt.getTime() <= Date.now()
	) {
		throw new HttpError(403, ErrorCodes.INVITE_INVALID);
	}
	if (invitation.email.toLowerCase() !== email.toLowerCase()) {
		throw new HttpError(403, ErrorCodes.INVITE_EMAIL_MISMATCH);
	}
}
