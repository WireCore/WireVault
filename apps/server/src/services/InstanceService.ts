import { AsyncLocalStorage } from 'node:async_hooks';
import prisma from 'database';
import type { Prisma } from '../generated/prisma/client';
import { REGISTRATION, SMTP_HOST } from 'globals';
import { consume } from 'services/InviteService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

type Tx = Prisma.TransactionClient;

/// What the sign-up request in progress carries: the transaction that holds
/// the registration lock, and the invite token the client sent.
export type RegistrationScope = { tx: Tx; inviteToken?: string };

export const registrationScope = new AsyncLocalStorage<RegistrationScope>();

/// `GET /api/v1/instance`: `setup` while there is no account yet.
export async function describe() {
	const accounts = await prisma.user.count();
	return {
		registration: accounts === 0 ? ('setup' as const) : REGISTRATION,
		mail: Boolean(SMTP_HOST),
	};
}

/// Serializes every registration: the first statement of the transaction.
/// Whoever gets the row decides alone; the next one waits until the first
/// commit and then sees its account.
export async function lockRegistration(tx: Tx): Promise<void> {
	const rows = await tx.$queryRaw<
		unknown[]
	>`SELECT \`key\` FROM \`InstanceSetting\` WHERE \`key\` = 'registration-lock' FOR UPDATE`;
	// The migration creates the row. Without it nothing is locked, so refuse
	// rather than risk two admins.
	if (rows.length !== 1) throw new Error('registration lock row is missing');
}

/// The role of the account that registers with `email`, or an error that
/// keeps it out. Call it inside the transaction that holds the lock, and
/// create the account in that same transaction: the invitation is burnt here.
export async function decideRole(
	email: string,
	inviteToken: string | undefined,
	tx: Tx
): Promise<'admin' | 'user'> {
	if ((await tx.user.count()) === 0) return 'admin';
	if (REGISTRATION === 'open') return 'user';
	if (!inviteToken) throw new HttpError(403, ErrorCodes.INVITE_REQUIRED);
	await consume(inviteToken, email, tx);
	return 'user';
}

/// Runs `signUp` (better-auth's sign-up handler) in one transaction that
/// holds the registration lock. Everything better-auth writes goes through
/// `scopedClient` into that transaction, so a refused or failed sign-up takes
/// the burnt invitation back with it.
export async function inRegistration(
	inviteToken: unknown,
	signUp: () => Promise<Response>
): Promise<Response> {
	try {
		return await prisma.$transaction(
			async (tx) => {
				await lockRegistration(tx);
				const response = await registrationScope.run(
					{
						tx,
						inviteToken:
							typeof inviteToken === 'string'
								? inviteToken
								: undefined,
					},
					signUp
				);
				// better-auth answers errors as a response, not by throwing.
				if (!response.ok) throw new Refused(response);
				return response;
			},
			{ maxWait: 10_000, timeout: 30_000 }
		);
	} catch (error) {
		if (error instanceof Refused) return error.response;
		throw error;
	}
}

class Refused extends Error {
	constructor(readonly response: Response) {
		super('sign-up refused');
	}
}
