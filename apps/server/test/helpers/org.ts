import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import prisma from '../../src/database';
import { auth as betterAuth } from '../../src/lib/auth';
import { create as createInvite } from '../../src/services/InviteService';
import { call } from './app';
import { cookies } from './authFlow';
import { assertTestDatabase } from './testDatabase';

/// Organisation flows through the real better-auth plugin and the /api/v1
/// routes, for the integration tests of organisation vaults.

export type Who = { id: string; cookie: string; name: string };

let counter = 0;
// better-auth limits sign-ups and sign-ins per address: one address per call.
const next = () =>
	`10.14.${Math.floor(counter / 250)}.${(counter++ % 250) + 1}`;

export const WRAP = 'wv1.x25519-xc20p.AAAA.BBBB.CCCC';
export const SEALED = 'wv1.xc20p.AAAA.BBBB';
export const pub = (fill: number) => Buffer.alloc(32, fill).toString('base64');

export const auth = (path: string, who: Who, payload: unknown) =>
	call('POST', `/api/auth/${path}`, {
		remoteAddress: next(),
		payload,
		headers: { cookie: who.cookie },
	});

export const api = (
	method: 'GET' | 'PUT' | 'PATCH' | 'POST' | 'DELETE',
	url: string,
	who: Who,
	payload?: unknown,
	headers: Record<string, string> = {}
) =>
	call(method, url, {
		remoteAddress: next(),
		payload,
		headers: { cookie: who.cookie, ...headers },
	});

/// How often `run` reads a session from the database.
export async function sessionReads(run: () => Promise<unknown>) {
	const { internalAdapter } = await betterAuth.$context;
	const findSession = vi.spyOn(internalAdapter, 'findSession');
	try {
		await run();
		return findSession.mock.calls.length;
	} finally {
		findSession.mockRestore();
	}
}

/// Everything the organisation tests create.
export async function resetDatabase() {
	assertTestDatabase(process.env.DATABASE_URL);
	await prisma.webhook.deleteMany();
	await prisma.auditEvent.deleteMany();
	await prisma.keyRequest.deleteMany();
	await prisma.vault.deleteMany();
	await prisma.organization.deleteMany();
	await prisma.session.deleteMany();
	await prisma.account.deleteMany();
	await prisma.user.deleteMany();
	await prisma.verification.deleteMany();
	await prisma.instanceInvite.deleteMany();
}

/// A signed-in account whose session has passed the possession proof.
export async function account(name: string): Promise<Who> {
	const email = `${name}@example.com`;
	const inviter = await prisma.user.findFirst({
		where: { instanceRole: 'admin' },
	});
	const inviteToken = inviter
		? new URL((await createInvite(inviter.id)).link).searchParams.get(
				'invite'
			)!
		: undefined;
	const password = 'correct horse';
	const up = await call('POST', '/api/auth/sign-up/email', {
		remoteAddress: next(),
		payload: { name, email, password, inviteToken },
	});
	expect(up.statusCode).toBe(200);
	await prisma.user.update({
		where: { email },
		data: { emailVerified: true },
	});
	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: next(),
		payload: { email, password },
	});
	expect(signedIn.statusCode).toBe(200);
	const user = await prisma.user.findUniqueOrThrow({ where: { email } });
	const session = await prisma.session.findFirstOrThrow({
		where: { userId: user.id },
		orderBy: { createdAt: 'desc' },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: session.id, verifiedAt: new Date() },
	});
	return { id: user.id, cookie: cookies(signedIn), name };
}

export async function createOrg(owner: Who) {
	const response = await auth('organization/create', owner, {
		name: 'Acme',
		slug: `acme-${randomUUID()}`,
	});
	expect(response.statusCode).toBe(200);
	return response.json<{ id: string }>().id;
}

export const memberId = async (orgId: string, who: Who) =>
	(
		await prisma.member.findUniqueOrThrow({
			where: {
				organizationId_userId: {
					organizationId: orgId,
					userId: who.id,
				},
			},
		})
	).id;

/// Invites `who` with `role` and accepts with their session; the member id.
export async function join(owner: Who, orgId: string, who: Who, role: string) {
	const invited = await auth('organization/invite-member', owner, {
		email: `${who.name}@example.com`,
		role,
		organizationId: orgId,
	});
	expect(invited.statusCode).toBe(200);
	const accepted = await auth('organization/accept-invitation', who, {
		invitationId: invited.json<{ id: string }>().id,
	});
	expect(accepted.statusCode).toBe(200);
	return memberId(orgId, who);
}

/// The org keys, with the owner's membership key.
export async function setKeys(
	owner: Who,
	orgId: string,
	keys: { orgPublicKey: string; membershipPublicKey: string } = {
		orgPublicKey: pub(9),
		membershipPublicKey: pub(1),
	}
) {
	const response = await api('PUT', `/api/v1/orgs/${orgId}/keys`, owner, {
		keyId: 1,
		publicKey: keys.orgPublicKey,
		membership: {
			publicKey: keys.membershipPublicKey,
			privateWrap: WRAP,
		},
		grant: { envelope: WRAP },
	});
	expect(response.statusCode).toBe(201);
}

export async function setMembershipKey(
	who: Who,
	orgId: string,
	publicKey = pub(2)
) {
	const response = await api(
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key`,
		who,
		{ keyId: 1, publicKey, privateWrap: WRAP }
	);
	expect(response.statusCode).toBe(201);
}

/// Fulfils every open `org_key` request `by` can (the org key reaches the
/// owners and admins waiting for it).
export async function grantOrgKeys(by: Who) {
	const response = await api('GET', '/api/v1/key-requests', by);
	expect(response.statusCode).toBe(200);
	for (const req of response.json<{ id: string; kind: string }[]>()) {
		if (req.kind !== 'org_key') continue;
		const done = await api('POST', `/api/v1/key-requests/${req.id}`, by, {
			envelope: WRAP,
		});
		expect(done.statusCode).toBe(204);
	}
}

export const setPolicy = (owner: Who, orgId: string, on: boolean) =>
	api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		adminsSeeAllVaults: on,
	});

export const removeMember = (by: Who, orgId: string, member: string) =>
	auth('organization/remove-member', by, {
		memberIdOrEmail: member,
		organizationId: orgId,
	});

export const uuid7 = () => {
	// A UUIDv7 as the routes want it: time in front, random behind.
	const hex = Date.now().toString(16).padStart(12, '0');
	const rest = randomUUID().replace(/-/g, '');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${rest.slice(0, 3)}-8${rest.slice(3, 6)}-${rest.slice(6, 18)}`;
};

/// POST /api/v1/vaults for an organisation; the org grant (wrapped to the
/// org key `orgKeyId`, default 1) unless `orgGrant` is false.
export const createOrgVault = (
	who: Who,
	orgId: string,
	opts: { id?: string; orgGrant?: boolean; orgKeyId?: number } = {}
) =>
	api('POST', '/api/v1/vaults', who, {
		id: opts.id ?? uuid7(),
		name: SEALED,
		keyVersion: 1,
		orgId,
		grant: { envelope: WRAP },
		...(opts.orgGrant !== false && {
			orgGrant: { envelope: WRAP, orgKeyId: opts.orgKeyId ?? 1 },
		}),
	});
