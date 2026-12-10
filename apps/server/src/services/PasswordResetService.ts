import { AsyncLocalStorage } from 'node:async_hooks';
import prisma from 'database';
import { auth } from 'lib/auth';
import { sendTemplatedMail } from 'lib/mails';
import { toLocale } from 'lib/locale';
import { PUBLIC_URL, SMTP_HOST } from 'globals';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

const baseUrl = (PUBLIC_URL ?? '').replace(/\/+$/, '');

/// Open while an admin asks for a reset link: `onResetPassword` writes the
/// link and the mail outcome here.
const adminReset = new AsyncLocalStorage<{ link?: string; mailed: boolean }>();

/// better-auth's `sendResetPassword`. Called for the admin's request (the link
/// goes into the context, plus a mail when SMTP is set) and for a user asking
/// for themselves (mail only; without SMTP nothing happens, and better-auth
/// answers as for any address). Resets the *login* password only.
export async function onResetPassword({
	user,
	token,
}: {
	user: { email: string; locale?: unknown };
	token: string;
}) {
	const link = `${baseUrl}/reset-password/${token}`;
	const scope = adminReset.getStore();
	if (scope) scope.link = link;
	if (!SMTP_HOST) return;
	try {
		await sendTemplatedMail(
			'password-reset',
			user.email,
			toLocale(user.locale) ?? 'en',
			{ resetlink: link }
		);
		if (scope) scope.mailed = true;
	} catch (error) {
		// The admin still gets the link; a self-service failure is the
		// caller's to see.
		if (!scope) throw error;
	}
}

/// A reset link for the login password of `userId`, mailed as well when SMTP
/// is configured. The master password is untouched.
export async function createLink(userId: string) {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { email: true, serviceOrgId: true },
	});
	// A service account has no login password to reset.
	if (!user || user.serviceOrgId) {
		throw new HttpError(404, ErrorCodes.NOT_FOUND);
	}
	const scope: { link?: string; mailed: boolean } = { mailed: false };
	await adminReset.run(scope, () =>
		auth.api.requestPasswordReset({
			body: {
				email: user.email,
				redirectTo: `${baseUrl}/reset-password`,
			},
		})
	);
	if (!scope.link) throw new Error('better-auth produced no reset link');
	return { link: scope.link, mailed: scope.mailed };
}
