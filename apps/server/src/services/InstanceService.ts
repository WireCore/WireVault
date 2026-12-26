import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import prisma from 'database';
import type { Prisma } from '../generated/prisma/client';
import {
	AUTH_MODE,
	PUBLIC_URL,
	REGISTRATION,
	SMTP_HOST,
	WIRECLOUD_APP_URL,
	WIRECLOUD_URL,
	isWireCloud,
} from 'globals';
import { checkOrgInvitation, consume, hashToken } from 'services/InviteService';
import { getCachedStorageLimits } from 'services/StorageService';
import { isRequired } from 'services/TwoFactorPolicyService';
import { ErrorCodes } from 'utils/ErrorCodes';
import { HttpError } from 'utils/http';

type Tx = Prisma.TransactionClient;

/// What the sign-up request in progress carries: the transaction that holds
/// the registration lock, and the invite token or organisation invitation the
/// client sent.
export type RegistrationScope = {
	tx: Tx;
	inviteToken?: string;
	orgInvitationId?: string;
};

export const registrationScope = new AsyncLocalStorage<RegistrationScope>();

/// The server's version (one for all parts, D16) and the oldest mobile app
/// that may still write: an older one shows "please update" and only reads.
const versions = {
	version: (
		JSON.parse(
			// eslint-disable-next-line security/detect-non-literal-fs-filename -- the server's own package.json
			readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
		) as { version: string }
	).version,
	minMobileVersion: '0.1.0',
};

// The address browsers and phones reach the instance at (behind a proxy not
// the one a request came in on): the web app's QR code for the mobile app.
const publicUrl = PUBLIC_URL?.replace(/\/+$/, '') || undefined;

/// `GET /api/v1/instance`: `setup` while there is no account yet. In
/// `wirecloud` mode accounts come from WireCloud: no registration here, and
/// the second factor is WireCloud's business.
export async function describe() {
	// Clients check a file against it before they seal and upload it.
	const { attachmentMaxFileBytes, sendMaxFileBytes } =
		await getCachedStorageLimits();
	if (isWireCloud()) {
		return {
			authMode: AUTH_MODE,
			wirecloudUrl: WIRECLOUD_URL,
			wirecloudAppUrl: WIRECLOUD_APP_URL,
			registration: 'closed' as const,
			mail: Boolean(SMTP_HOST),
			require2fa: false,
			attachmentMaxFileBytes,
			sendMaxFileBytes,
			publicUrl,
			...versions,
		};
	}
	const accounts = await prisma.user.count();
	return {
		authMode: AUTH_MODE,
		registration: accounts === 0 ? ('setup' as const) : REGISTRATION,
		mail: Boolean(SMTP_HOST),
		require2fa: await isRequired(),
		attachmentMaxFileBytes,
		sendMaxFileBytes,
		publicUrl,
		...versions,
	};
}

/// Serializes every registration: the first statement of the transaction.
/// Whoever gets the row decides alone; the next one waits until the first
/// commit and then sees its account.
export async function lockRegistration(tx: Tx): Promise<void> {
	// Bounded wait: a stuck holder must not pin connections for the default
	// 50 s (see `inRegistration`).
	const rows = await tx.$queryRaw<
		unknown[]
	>`SET STATEMENT innodb_lock_wait_timeout = 5 FOR SELECT \`key\` FROM \`InstanceSetting\` WHERE \`key\` = 'registration-lock' FOR UPDATE`;
	// The migration creates the row. Without it nothing is locked, so refuse
	// rather than risk two admins.
	if (rows.length !== 1) throw new Error('registration lock row is missing');
}

/// A look at the registration request without the lock or a transaction:
/// refuses what the lock could only refuse later (invite required, unknown,
/// used or expired), so that attempts without a valid invite never queue up
/// for the lock or hold a connection. The decision stays with `decideRole`
/// under the lock; this one only turns away the obvious.
export async function precheck(
	inviteToken: unknown,
	orgInvitationId: unknown,
	email: unknown
): Promise<void> {
	if (REGISTRATION === 'open') return;
	if ((await prisma.user.count()) === 0) return;
	if (typeof inviteToken !== 'string' || inviteToken === '') {
		if (typeof orgInvitationId === 'string' && orgInvitationId !== '') {
			return checkOrgInvitation(
				orgInvitationId,
				typeof email === 'string' ? email : '',
				prisma
			);
		}
		throw new HttpError(403, ErrorCodes.INVITE_REQUIRED);
	}
	const invite = await prisma.instanceInvite.findUnique({
		where: { tokenHash: hashToken(inviteToken) },
	});
	if (!invite || invite.usedAt || invite.expiresAt.getTime() <= Date.now()) {
		throw new HttpError(403, ErrorCodes.INVITE_INVALID);
	}
}

/// The role of the account that registers with `email`, or an error that
/// keeps it out. Call it inside the transaction that holds the lock, and
/// create the account in that same transaction: the invitation is burnt here.
/// An instance invite wins over an organisation invitation, which is only
/// checked, not used up.
export async function decideRole(
	email: string,
	inviteToken: string | undefined,
	tx: Tx,
	orgInvitationId?: string
): Promise<'admin' | 'user'> {
	if ((await tx.user.count()) === 0) return 'admin';
	if (REGISTRATION === 'open') return 'user';
	if (inviteToken) await consume(inviteToken, email, tx);
	else if (orgInvitationId) {
		await checkOrgInvitation(orgInvitationId, email, tx);
	} else throw new HttpError(403, ErrorCodes.INVITE_REQUIRED);
	return 'user';
}

/// Runs `signUp` (better-auth's sign-up handler) in one transaction that
/// holds the registration lock. Everything better-auth writes goes through
/// `scopedClient` into that transaction, so a refused or failed sign-up takes
/// the burnt invitation back with it.
export async function inRegistration(
	inviteToken: unknown,
	signUp: () => Promise<Response>,
	orgInvitationId?: unknown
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
						orgInvitationId:
							typeof orgInvitationId === 'string'
								? orgInvitationId
								: undefined,
					},
					signUp
				);
				// better-auth answers errors as a response, not by throwing.
				if (!response.ok) throw new Refused(response);
				return response;
			},
			{ maxWait: 3_000, timeout: 20_000 }
		);
	} catch (error) {
		if (error instanceof Refused) return error.response;
		if (isBusy(error)) {
			throw new HttpError(503, ErrorCodes.REGISTRATION_BUSY);
		}
		throw error;
	}
}

class Refused extends Error {
	constructor(readonly response: Response) {
		super('sign-up refused');
	}
}

/// No connection in time (Prisma P2028/P2024) or no lock in time (MariaDB
/// 1205): too many registrations at once, try again later.
function isBusy(error: unknown): boolean {
	const { code, message } = error as { code?: string; message?: string };
	return (
		code === 'P2028' ||
		code === 'P2024' ||
		/lock wait timeout|\b1205\b/i.test(message ?? '')
	);
}
