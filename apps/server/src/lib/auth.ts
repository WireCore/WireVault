import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import prisma from 'database';
import app from 'index';
import { sendTemplatedMail } from 'lib/mails';
import { toLocale } from 'lib/locale';
import { attachUser } from 'services/InviteService';
import { decideRole, registrationScope } from 'services/InstanceService';
import { BETTER_AUTH_SECRET, PUBLIC_URL, SMTP_HOST } from 'globals';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

/// The client better-auth talks to. During a sign-up it is the transaction of
/// `inRegistration` (which holds the registration lock), otherwise the plain
/// client, so the role decision and the account land in one commit.
const scopedClient = new Proxy(prisma, {
	get(target, property): unknown {
		const client = registrationScope.getStore()?.tx ?? target;
		const value = Reflect.get(client, property) as unknown;
		return typeof value === 'function'
			? (value as (...args: unknown[]) => unknown).bind(client)
			: value;
	},
});

const baseUrl = (PUBLIC_URL ?? '').replace(/\/+$/, '');

/// better-auth appends `callbackURL=/` when nobody sends one and redirects
/// there after the verification. Without it `verify-email` answers with
/// `{"status":true}`.
function withoutRootCallback(url: string): string {
	const link = new URL(url);
	if (link.searchParams.get('callbackURL') === '/') {
		link.searchParams.delete('callbackURL');
	}
	return link.toString();
}

export const auth = betterAuth({
	// Given explicitly rather than left to better-auth's own reading of the
	// environment, so that the secret can also come from a file (`_FILE`).
	secret: BETTER_AUTH_SECRET,
	baseURL: PUBLIC_URL,
	// Three attempts per ten seconds for sign-in and sign-up, three per minute
	// for mails. Enabled regardless of `NODE_ENV`. `routes/auth.route.ts` sets
	// the address from `request.ip`; the counter lives in memory.
	rateLimit: { enabled: true },
	database: prismaAdapter(scopedClient, { provider: 'mysql' }),
	user: {
		additionalFields: {
			// Set by the registration rule only, never by the client.
			instanceRole: {
				type: 'string',
				required: false,
				input: false,
				defaultValue: 'user',
			},
			// The language of this account's mails.
			locale: {
				type: 'string',
				required: false,
				input: true,
				defaultValue: 'en',
			},
		},
	},
	databaseHooks: {
		user: {
			create: {
				// The registration rule (D39). Runs inside the transaction of
				// `inRegistration`; without one nothing may create an account.
				before: async (user) => {
					const scope = registrationScope.getStore();
					try {
						if (!scope) {
							throw new HttpError(
								403,
								ErrorCodes.INVITE_REQUIRED
							);
						}
						const instanceRole = await decideRole(
							user.email,
							scope.inviteToken,
							scope.tx
						);
						return {
							data: {
								...user,
								instanceRole,
								locale:
									toLocale(
										(user as { locale?: unknown }).locale
									) ?? 'en',
							},
						};
					} catch (error) {
						if (error instanceof HttpError) {
							throw new APIError('FORBIDDEN', {
								code: error.code,
								message: error.code,
							});
						}
						throw error;
					}
				},
				after: async (user) => {
					const scope = registrationScope.getStore();
					if (scope?.inviteToken) {
						await attachUser(scope.inviteToken, user.id, scope.tx);
					}
				},
			},
		},
	},
	emailAndPassword: {
		enabled: true,
		// Resets the *login password*, not the master password: whoever loses
		// that one needs a recovery code. Without mail there is no reset.
		...(SMTP_HOST
			? {
					sendResetPassword: async ({
						user,
						token,
					}: {
						user: { email: string; locale?: unknown };
						token: string;
					}) => {
						await sendTemplatedMail(
							'password-reset',
							user.email,
							toLocale(user.locale) ?? 'en',
							{ resetlink: `${baseUrl}/reset-password/${token}` }
						);
					},
				}
			: {}),
	},
	emailVerification: {
		sendOnSignUp: Boolean(SMTP_HOST),
		sendVerificationEmail: async ({ user, url }, request) => {
			try {
				await sendTemplatedMail(
					'email-verification',
					user.email,
					toLocale((user as { locale?: unknown }).locale) ?? 'en',
					{ verifylink: withoutRootCallback(url) }
				);
			} catch (error) {
				// On sign-up the mail goes out on the side: if it fails, the
				// account is still created, and the explicit request for a new
				// mail reports the error.
				if (request && !request.url.includes('/sign-up/')) throw error;
				app.log.error(error, 'Verification mail not sent');
			}
		},
	},
});
