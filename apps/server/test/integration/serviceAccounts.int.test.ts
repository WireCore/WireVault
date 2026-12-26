import { beforeEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import prisma from '../../src/database';
import { call } from '../helpers/app';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	createOrg,
	auth,
	createOrgVault,
	grantOrgKeys,
	join,
	memberId,
	pub,
	removeMember,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';
import {
	createServiceAccount,
	createToken,
	newToken,
	serviceCall,
	tokenSession,
} from '../helpers/serviceAccount';

/// Automation service accounts (phase 5, task 3): created by owners and
/// admins, signed in with a token (`wvs_<tokenId>_<secret>`, the server sees
/// only `SHA-256(authKey)` and the sealed key), read-only grants, and a
/// session that reaches `GET /sync` and its own keys only.

let owner: Who;
let orgId: string;

beforeEach(async () => {
	await resetDatabase();
	owner = await account('owner');
	orgId = await createOrg(owner);
	await setKeys(owner, orgId);
});

const DAY = 24 * 60 * 60 * 1000;
const base = () => `/api/v1/orgs/${orgId}/service-accounts`;
const codeOf = (response: {
	statusCode: number;
	json: () => { code?: string };
}) => [response.statusCode, response.json().code];

/// An account with a token and a session from it.
async function signedIn(by: Who = owner, org = orgId) {
	const created = await createServiceAccount(by, org);
	const token = newToken();
	const made = await createToken(by, org, created.id, token.body);
	expect(made.statusCode).toBe(201);
	const opened = await tokenSession(token.signIn);
	expect(opened.statusCode).toBe(201);
	return {
		...created,
		token,
		session: opened.json<{ token: string }>().token,
	};
}

async function sharedVault(memberId: string, role = 'read') {
	const created = await createOrgVault(owner, orgId);
	expect(created.statusCode).toBe(201);
	const vaultId = created.json<{ id: string }>().id;
	const grant = await shareWith(vaultId, memberId, role);
	return { vaultId, grant };
}

const shareWith = (vaultId: string, memberId: string, role: string) =>
	api('POST', `/api/v1/vaults/${vaultId}/grants`, owner, {
		memberId,
		membershipKeyId: 1,
		role,
		keyVersion: 1,
		envelope: WRAP,
	});

const syncedVaults = async (session: string) => {
	const response = await serviceCall(session, 'GET', '/api/v1/sync');
	expect(response.statusCode).toBe(200);
	return response.json<{ vaults: { id: string; role: string }[] }>().vaults;
};

/// Makes `who`'s sessions older than the 10 fresh minutes.
const staleSession = (who: Who) =>
	prisma.session.updateMany({
		where: { userId: who.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});

test('owners and admins create service accounts; members and stale sessions are refused', async () => {
	const created = await api('POST', base(), owner, {
		name: 'CI deploy',
		publicKey: pub(7),
		membership: { publicKey: pub(8), privateWrap: WRAP },
		orgWrap: { orgKeyId: 1, envelope: WRAP },
	});
	expect(created.statusCode).toBe(201);
	const { id, memberId } = created.json<{ id: string; memberId: string }>();
	const user = await prisma.user.findUniqueOrThrow({
		where: { id },
		include: { accounts: true, keys: true, memberships: true },
	});
	expect(user).toMatchObject({
		name: 'CI deploy',
		email: `automation-${id}@service.invalid`,
		serviceOrgId: orgId,
		serviceKind: 'automation',
		accounts: [],
	});
	// Wrapped to the org key, for new tokens.
	expect(user.keys).toMatchObject({
		keyId: 1,
		orgWrap: WRAP,
		orgWrapKeyId: 1,
		createdById: owner.id,
	});
	expect(Buffer.from(user.keys!.publicKey).toString('base64')).toBe(pub(7));
	expect(user.memberships).toMatchObject([
		{ id: memberId, organizationId: orgId, role: 'member' },
	]);
	const key = await prisma.membershipKey.findUniqueOrThrow({
		where: { memberId },
	});
	expect(key).toMatchObject({ keyId: 1, userId: id, privateWrap: WRAP });
	// Never in the all-members team.
	expect(await prisma.teamMember.count({ where: { userId: id } })).toBe(0);
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'service_account.create',
				actorUserId: owner.id,
				targetId: id,
			},
		})
	).toBe(1);

	const admin = await account('admin');
	await join(owner, orgId, admin, 'admin');
	expect((await api('POST', base(), admin, body())).statusCode).toBe(201);

	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	expect(codeOf(await api('POST', base(), bob, body()))).toEqual([
		403,
		'A-NATR',
	]);
	const outsider = await account('eve');
	expect(codeOf(await api('POST', base(), outsider, body()))).toEqual([
		404,
		'O-NF',
	]);

	await staleSession(admin);
	expect(codeOf(await api('POST', base(), admin, body()))).toEqual([
		403,
		'A-RA',
	]);
	// Malformed keys are 400.
	expect(
		(
			await api('POST', base(), owner, {
				...body(),
				publicKey: 'short',
			})
		).statusCode
	).toBe(400);
	// The org wrap names the current org key, which must not be stale, and
	// an org without keys takes no account.
	expect(
		codeOf(
			await api('POST', base(), owner, {
				...body(),
				orgWrap: { orgKeyId: 2, envelope: WRAP },
			})
		)
	).toEqual([409, 'RO-VER']);
	const noWrap: Record<string, unknown> = body();
	delete noWrap.orgWrap;
	expect((await api('POST', base(), owner, noWrap)).statusCode).toBe(400);
	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });
	expect(codeOf(await api('POST', base(), owner, body()))).toEqual([
		409,
		'RO-ORD',
	]);
	const bare = await createOrg(owner);
	expect(
		codeOf(
			await api(
				'POST',
				`/api/v1/orgs/${bare}/service-accounts`,
				owner,
				body()
			)
		)
	).toEqual([409, 'O-NK']);
});

const body = () => ({
	name: 'CI',
	publicKey: pub(7),
	membership: { publicKey: pub(8), privateWrap: WRAP },
	orgWrap: { orgKeyId: 1, envelope: WRAP },
});

test('at most 50 automation accounts per org (SA-LIM); the provisioner and other orgs do not count', async () => {
	const provisioner = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		owner
	);
	expect(provisioner.statusCode).toBe(201);
	const otherOrg = await createOrg(owner);
	await prisma.user.createMany({
		data: [
			...Array.from({ length: 49 }, (_, i) => ({
				id: randomUUID(),
				name: `bulk ${i}`,
				email: `bulk-${i}@service.invalid`,
				serviceOrgId: orgId,
				serviceKind: 'automation',
			})),
			{
				id: randomUUID(),
				name: 'elsewhere',
				email: 'elsewhere@service.invalid',
				serviceOrgId: otherOrg,
				serviceKind: 'automation',
			},
		],
	});

	expect((await api('POST', base(), owner, body())).statusCode).toBe(201);
	expect(codeOf(await api('POST', base(), owner, body()))).toEqual([
		409,
		'SA-LIM',
	]);
	expect(
		await prisma.user.count({
			where: { serviceOrgId: orgId, serviceKind: 'automation' },
		})
	).toBe(50);
});

test('the list shows accounts and their tokens to owners and admins, never a secret', async () => {
	const created = await createServiceAccount(owner, orgId, 'CI');
	const token = newToken();
	expect(
		(
			await createToken(owner, orgId, created.id, {
				...token.body,
				name: 'deploy',
			})
		).statusCode
	).toBe(201);

	const listed = await api('GET', base(), owner);
	expect(listed.statusCode).toBe(200);
	const [entry, ...rest] = listed.json<Record<string, unknown>[]>();
	expect(rest).toEqual([]);
	expect(entry).toMatchObject({
		id: created.id,
		memberId: created.memberId,
		name: 'CI',
		publicKey: pub(7),
		membershipKey: { keyId: 1, publicKey: pub(8) },
		orgWrap: { orgKeyId: 1, envelope: WRAP },
		tokens: [
			{
				id: token.id,
				name: 'deploy',
				expiresAt: token.body.expiresAt,
				revokedAt: null,
			},
		],
	});
	const text = listed.body;
	expect(text).not.toContain(token.body.authKeyHash);
	expect(text).not.toContain(token.body.wrappedKey);

	// The member list tells it from people and from the provisioner.
	const members = await api('GET', `/api/v1/orgs/${orgId}/members`, owner);
	expect(
		members
			.json<
				{ memberId: string; service: boolean; serviceKind: string }[]
			>()
			.map((m) => [
				m.memberId === created.memberId,
				m.service,
				m.serviceKind,
			])
	).toEqual([
		[false, false, null],
		[true, true, 'automation'],
	]);

	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	expect(codeOf(await api('GET', base(), bob))).toEqual([403, 'A-NATR']);
});

test('a token needs an expiry in the future and at most 365 days ahead; the answer echoes no secret', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const at = (ms: number) => new Date(Date.now() + ms).toISOString();
	for (const expiresAt of [at(-60_000), at(366 * DAY), 'soon']) {
		const refused = await createToken(owner, orgId, id, {
			...newToken().body,
			expiresAt,
		});
		expect(codeOf(refused)).toEqual([400, 'V-IP']);
	}
	const withoutExpiry: Record<string, unknown> = newToken().body;
	delete withoutExpiry.expiresAt;
	expect(
		(await createToken(owner, orgId, id, withoutExpiry)).statusCode
	).toBe(400);
	expect(await prisma.serviceToken.count()).toBe(0);

	const token = newToken(365 * DAY - 60_000);
	const made = await createToken(owner, orgId, id, token.body);
	expect(made.statusCode).toBe(201);
	expect(made.json()).toEqual({
		id: token.id,
		name: null,
		expiresAt: token.body.expiresAt,
		revokedAt: null,
		createdAt: expect.any(String),
	});
	const row = await prisma.serviceToken.findUniqueOrThrow({
		where: { id: token.id },
	});
	expect(row).toMatchObject({
		userId: id,
		kind: 'token',
		wrappedKey: token.body.wrappedKey,
	});
	expect(Buffer.from(row.tokenHash).toString('base64')).toBe(
		token.body.authKeyHash
	);
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'service_account.token.create',
				actorUserId: owner.id,
				targetId: id,
				data: { path: '$.tokenId', equals: token.id },
			},
		})
	).toBe(1);
	// The same token id twice is refused.
	expect(
		codeOf(
			await createToken(owner, orgId, id, {
				...newToken().body,
				tokenId: token.id,
			})
		)
	).toEqual([400, 'V-IP']);

	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	expect(codeOf(await createToken(bob, orgId, id, newToken().body))).toEqual([
		403,
		'A-NATR',
	]);
	await staleSession(owner);
	expect(
		codeOf(await createToken(owner, orgId, id, newToken().body))
	).toEqual([403, 'A-RA']);
});

test('token sign-in answers the session and the sealed key only for the right authKey; unknown, wrong and malformed are 401 SA-TOK', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const token = newToken();
	expect((await createToken(owner, orgId, id, token.body)).statusCode).toBe(
		201
	);

	const wrong = newToken();
	expect(
		codeOf(
			await tokenSession({ tokenId: token.id, authKey: wrong.authKey })
		)
	).toEqual([401, 'SA-TOK']);
	expect(
		codeOf(
			await tokenSession({
				tokenId: randomUUID(),
				authKey: token.authKey,
			})
		)
	).toEqual([401, 'SA-TOK']);
	for (const malformed of [
		{ tokenId: token.id, authKey: 'not-a-key' },
		{ tokenId: 'not-a-uuid', authKey: token.authKey },
	]) {
		expect(codeOf(await tokenSession(malformed))).toEqual([401, 'SA-TOK']);
	}

	const opened = await tokenSession(token.signIn);
	expect(opened.statusCode).toBe(201);
	const answer = opened.json<{
		token: string;
		sessionId: string;
		wrappedKey: string;
		accountId: string;
		orgId: string;
		expiresAt: string;
	}>();
	expect(Object.keys(answer).sort()).toEqual([
		'accountId',
		'expiresAt',
		'orgId',
		'sessionId',
		'token',
		'wrappedKey',
	]);
	expect(answer).toMatchObject({
		wrappedKey: token.body.wrappedKey,
		accountId: id,
		orgId,
	});
	// The session ends no later than the token.
	expect(new Date(answer.expiresAt).getTime()).toBeLessThanOrEqual(
		new Date(token.body.expiresAt).getTime()
	);
	const session = await prisma.session.findFirstOrThrow({
		where: { userId: id },
	});
	expect(session.serviceTokenId).toBe(token.id);
	expect(answer.sessionId).toBe(session.id);
	expect(session.expiresAt.getTime()).toBe(
		new Date(answer.expiresAt).getTime()
	);
	// Proven at sign-in: the token holds the key that opens the account key.
	expect(
		(await serviceCall(answer.token, 'GET', '/api/v1/sync')).statusCode
	).toBe(200);
	const keys = await serviceCall(answer.token, 'GET', '/api/v1/keys/me');
	expect(keys.statusCode).toBe(200);
	expect(keys.json()).toMatchObject({ keyId: 1, publicKey: pub(7) });
});

test('a session ends no later than a token that runs out sooner than a week', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const token = newToken(60 * 60_000);
	await createToken(owner, orgId, id, token.body);
	const opened = await tokenSession(token.signIn);
	expect(opened.json<{ expiresAt: string }>().expiresAt).toBe(
		token.body.expiresAt
	);
});

test('an expired token is 401 SA-TOK at sign-in and for its sessions', async () => {
	const sa = await signedIn();
	await prisma.serviceToken.update({
		where: { id: sa.token.id },
		data: { expiresAt: new Date(Date.now() - 1000) },
	});
	expect(codeOf(await tokenSession(sa.token.signIn))).toEqual([
		401,
		'SA-TOK',
	]);
	expect(
		codeOf(await serviceCall(sa.session, 'GET', '/api/v1/sync'))
	).toEqual([401, 'SA-TOK']);
	expect(await prisma.session.count({ where: { userId: sa.id } })).toBe(0);
});

test('revoking a token ends its sessions and its sign-in; the other token keeps working', async () => {
	const sa = await signedIn();
	const other = newToken();
	await createToken(owner, orgId, sa.id, other.body);
	const otherSession = (await tokenSession(other.signIn)).json<{
		token: string;
	}>().token;

	const url = `${base()}/${sa.id}/tokens/${sa.token.id}`;
	// Revoking needs no fresh session.
	await staleSession(owner);
	expect((await api('DELETE', url, owner)).statusCode).toBe(204);
	expect(
		await prisma.serviceToken.findUniqueOrThrow({
			where: { id: sa.token.id },
		})
	).toMatchObject({ revokedAt: expect.any(Date) });
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'service_account.token.revoke',
				targetId: sa.id,
				data: { path: '$.tokenId', equals: sa.token.id },
			},
		})
	).toBe(1);
	// Again: nothing changes.
	expect((await api('DELETE', url, owner)).statusCode).toBe(204);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'service_account.token.revoke' },
		})
	).toBe(1);

	expect(codeOf(await tokenSession(sa.token.signIn))).toEqual([
		401,
		'SA-TOK',
	]);
	expect(
		codeOf(await serviceCall(sa.session, 'GET', '/api/v1/sync'))
	).toEqual([401, 'A-NA']);
	expect(
		(await serviceCall(otherSession, 'GET', '/api/v1/sync')).statusCode
	).toBe(200);

	expect(
		codeOf(
			await api(
				'DELETE',
				`${base()}/${sa.id}/tokens/${randomUUID()}`,
				owner
			)
		)
	).toEqual([404, 'SA-NF']);
	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	expect(
		codeOf(
			await api('DELETE', `${base()}/${sa.id}/tokens/${other.id}`, bob)
		)
	).toEqual([403, 'A-NATR']);
});

test('a revocation that races a sign-in still refuses the session it made', async () => {
	const sa = await signedIn();
	// As if the sign-in had committed its session after the revocation.
	await prisma.serviceToken.update({
		where: { id: sa.token.id },
		data: { revokedAt: new Date() },
	});
	expect(
		codeOf(await serviceCall(sa.session, 'GET', '/api/v1/sync'))
	).toEqual([401, 'SA-TOK']);
});

test('the session sees only the vaults granted to it and writes nothing (SA-RO), reads elsewhere are PV-SVC', async () => {
	const sa = await signedIn();
	const { vaultId, grant } = await sharedVault(sa.memberId);
	expect(grant.statusCode).toBe(201);
	const hidden = await createOrgVault(owner, orgId);
	const hiddenId = hidden.json<{ id: string }>().id;
	const itemId = uuid7();
	const item = await api('POST', `/api/v1/vaults/${vaultId}/items`, owner, {
		id: itemId,
		itemKey: SEALED,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: SEALED,
	});
	expect(item.statusCode).toBe(201);

	const sync = await serviceCall(sa.session, 'GET', '/api/v1/sync');
	expect(sync.statusCode).toBe(200);
	const synced = sync.json<{
		vaults: { id: string; role: string }[];
		items: { id: string }[];
		orgs: { id: string; membership: { key: { privateWrap: string } } }[];
	}>();
	expect(synced.vaults.map((v) => [v.id, v.role])).toEqual([
		[vaultId, 'read'],
	]);
	expect(synced.items.map((i) => i.id)).toEqual([itemId]);
	expect(synced.orgs).toMatchObject([
		{ id: orgId, membership: { key: { privateWrap: WRAP } } },
	]);

	// Valid bodies: the schema is checked before the session.
	const ITEM = {
		itemKey: SEALED,
		itemKeyVersion: 1,
		vaultKeyVersion: 1,
		schemaVersion: 1,
		data: SEALED,
	};
	const ifMatch = { 'if-match': '"1"' };
	const writes: [
		'POST' | 'PUT' | 'DELETE',
		string,
		unknown?,
		Record<string, string>?,
	][] = [
		['POST', `/api/v1/vaults/${vaultId}/items`, { id: uuid7(), ...ITEM }],
		[
			'PUT',
			`/api/v1/items/${itemId}`,
			{ data: SEALED, schemaVersion: 1 },
			ifMatch,
		],
		['DELETE', `/api/v1/items/${itemId}`, undefined, ifMatch],
		[
			'POST',
			'/api/v1/vaults',
			{
				id: uuid7(),
				name: SEALED,
				keyVersion: 1,
				grant: { envelope: WRAP },
			},
		],
		[
			'POST',
			`/api/v1/vaults/${vaultId}/grants`,
			{
				memberId: sa.memberId,
				membershipKeyId: 1,
				role: 'read',
				keyVersion: 1,
				envelope: WRAP,
			},
		],
		[
			'PUT',
			`/api/v1/orgs/${orgId}/membership-key`,
			{ keyId: 1, publicKey: pub(3), privateWrap: WRAP },
		],
		['POST', '/api/v1/keys/me/proof/challenge'],
		['DELETE', '/api/v1/sessions'],
	];
	for (const [method, url, payload, headers] of writes) {
		const response = await call(method, url, {
			payload,
			headers: { authorization: `Bearer ${sa.session}`, ...headers },
		});
		expect([method, url, ...codeOf(response)]).toEqual([
			method,
			url,
			403,
			'SA-RO',
		]);
	}
	for (const url of [
		`/api/v1/items/${itemId}/history`,
		`/api/v1/vaults/${hiddenId}/grants`,
		`/api/v1/orgs/${orgId}/members`,
		'/api/v1/key-requests',
		'/api/v1/sessions',
	]) {
		expect([
			url,
			...codeOf(await serviceCall(sa.session, 'GET', url)),
		]).toEqual([url, 403, 'PV-SVC']);
	}
	// /api/auth with the bearer token is closed to it.
	const leave = await call('POST', '/api/auth/organization/leave', {
		payload: { organizationId: orgId },
		headers: { authorization: `Bearer ${sa.session}` },
	});
	expect(leave.statusCode).toBe(403);
	expect(await prisma.member.count({ where: { userId: sa.id } })).toBe(1);

	// It may end its own session.
	const own = await prisma.session.findFirstOrThrow({
		where: { userId: sa.id },
	});
	expect(
		(await serviceCall(sa.session, 'DELETE', `/api/v1/sessions/${own.id}`))
			.statusCode
	).toBe(204);
	expect(
		codeOf(await serviceCall(sa.session, 'GET', '/api/v1/sync'))
	).toEqual([401, 'A-NA']);
});

test('its session as a cookie gets nothing from /get-session (PV-SVC)', async () => {
	const sa = await signedIn();
	const name = owner.cookie.match(/([^\s;=]*session_token)=/)![1];
	const response = await call('GET', '/api/auth/get-session', {
		headers: { cookie: `${name}=${sa.session}` },
	});
	expect(codeOf(response)).toEqual([403, 'PV-SVC']);
});

test('a token of another org sees nothing of this one', async () => {
	const other = await account('other');
	const otherOrg = await createOrg(other);
	await setKeys(other, otherOrg);
	const foreign = await signedIn(other, otherOrg);
	await sharedVault((await signedIn()).memberId);

	expect(await syncedVaults(foreign.session)).toEqual([]);
	// Its manager reaches nothing of this org's accounts, and the reverse.
	const mine = await createServiceAccount(owner, orgId);
	expect(
		codeOf(await createToken(other, orgId, mine.id, newToken().body))
	).toEqual([404, 'O-NF']);
	expect(
		codeOf(await createToken(owner, orgId, foreign.id, newToken().body))
	).toEqual([404, 'SA-NF']);
	expect(
		codeOf(
			await api(
				'DELETE',
				`${base()}/${foreign.id}/tokens/${foreign.token.id}`,
				owner
			)
		)
	).toEqual([404, 'SA-NF']);
	expect(
		codeOf(await api('DELETE', `${base()}/${foreign.id}`, owner))
	).toEqual([404, 'SA-NF']);
});

test('grants to a service account are read only (SA-RO), also as a role change; teams refuse it', async () => {
	const { memberId } = await createServiceAccount(owner, orgId);
	const created = await createOrgVault(owner, orgId);
	const vaultId = created.json<{ id: string }>().id;
	expect(codeOf(await shareWith(vaultId, memberId, 'write'))).toEqual([
		403,
		'SA-RO',
	]);
	expect(codeOf(await shareWith(vaultId, memberId, 'manage'))).toEqual([
		403,
		'SA-RO',
	]);
	const read = await shareWith(vaultId, memberId, 'read');
	expect(read.statusCode).toBe(201);
	const grantId = read.json<{ id: string }>().id;
	expect(
		await prisma.auditEvent.count({
			where: {
				action: 'vault.grant',
				targetId: vaultId,
				data: { path: '$.memberId', equals: memberId },
			},
		})
	).toBe(1);
	expect(
		codeOf(
			await api(
				'PATCH',
				`/api/v1/vaults/${vaultId}/grants/${grantId}`,
				owner,
				{ role: 'write' }
			)
		)
	).toEqual([403, 'SA-RO']);
	expect(
		await prisma.vaultGrant.findUniqueOrThrow({ where: { id: grantId } })
	).toMatchObject({ role: 'read' });

	const team = await prisma.team.create({
		data: {
			id: randomUUID(),
			name: SEALED,
			organizationId: orgId,
			createdAt: new Date(),
		},
	});
	expect(
		codeOf(
			await api('POST', `/api/v1/teams/${team.id}/members`, owner, {
				memberId,
			})
		)
	).toEqual([403, 'SA-RO']);
});

test('a vault rotation re-grants the service account (read), and it reads the new version', async () => {
	const sa = await signedIn();
	const { vaultId } = await sharedVault(sa.memberId);
	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, owner);
	expect(info.statusCode).toBe(200);
	const recipients = info.json<{
		recipients: {
			granteeType: string;
			granteeId: string;
			role: string;
			keyId: number;
		}[];
	}>().recipients;
	expect(recipients).toContainEqual(
		expect.objectContaining({
			granteeType: 'member',
			granteeId: sa.memberId,
			role: 'read',
		})
	);
	const start = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		owner,
		{
			fromVersion: 1,
			toVersion: 2,
			name: SEALED,
			link: SEALED,
			grants: recipients.map((r) => ({ ...r, envelope: WRAP })),
		}
	);
	expect(start.statusCode).toBe(204);
	const done = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/complete`,
		owner,
		{ toVersion: 2 }
	);
	expect(done.statusCode).toBe(204);

	expect(
		await prisma.vaultGrant.findMany({
			where: { vaultId, granteeId: sa.memberId },
			select: { keyVersion: true, role: true },
		})
	).toEqual([{ keyVersion: 2, role: 'read' }]);
	const sync = await serviceCall(sa.session, 'GET', '/api/v1/sync');
	expect(
		sync.json<{ vaults: { id: string; keyVersion: number }[] }>().vaults
	).toMatchObject([{ id: vaultId, keyVersion: 2, role: 'read' }]);
});

test('removing the grant hides the vault from the service account', async () => {
	const sa = await signedIn();
	const { vaultId, grant } = await sharedVault(sa.memberId);
	expect(await syncedVaults(sa.session)).toHaveLength(1);

	const grantId = grant.json<{ id: string }>().id;
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/vaults/${vaultId}/grants/${grantId}`,
				owner
			)
		).statusCode
	).toBe(204);
	expect(await syncedVaults(sa.session)).toEqual([]);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'vault.grant.revoke', targetId: vaultId },
		})
	).toBe(1);
});

test('deleting the account ends its sessions and tokens and removes its grants', async () => {
	const sa = await signedIn();
	const { vaultId } = await sharedVault(sa.memberId);
	const bob = await account('bob');
	await join(owner, orgId, bob, 'member');
	const url = `${base()}/${sa.id}`;
	expect(codeOf(await api('DELETE', url, bob))).toEqual([403, 'A-NATR']);

	expect((await api('DELETE', url, owner)).statusCode).toBe(204);
	expect(await prisma.user.count({ where: { id: sa.id } })).toBe(0);
	expect(await prisma.member.count({ where: { id: sa.memberId } })).toBe(0);
	expect(await prisma.serviceToken.count()).toBe(0);
	expect(await prisma.session.count({ where: { userId: sa.id } })).toBe(0);
	expect(
		await prisma.vaultGrant.count({ where: { granteeId: sa.memberId } })
	).toBe(0);
	// It may have kept the vault key: the vault wants a new one.
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true, exposedAt: expect.any(Date) });
	expect(
		await prisma.auditEvent.count({
			where: {
				orgId,
				action: 'service_account.delete',
				actorUserId: owner.id,
				targetId: sa.id,
			},
		})
	).toBe(1);
	expect(
		codeOf(await serviceCall(sa.session, 'GET', '/api/v1/sync'))
	).toEqual([401, 'A-NA']);
	expect(codeOf(await tokenSession(sa.token.signIn))).toEqual([
		401,
		'SA-TOK',
	]);
	expect(codeOf(await api('DELETE', url, owner))).toEqual([404, 'SA-NF']);

	// Deleting needs a fresh session.
	const next = await createServiceAccount(owner, orgId);
	await staleSession(owner);
	expect(codeOf(await api('DELETE', `${base()}/${next.id}`, owner))).toEqual([
		403,
		'A-RA',
	]);
});

test('the provisioner keeps its own route list (PV-SVC)', async () => {
	const created = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		owner
	);
	const { setupToken } = created.json<{ setupToken: string }>();
	const setup = await call('POST', '/api/v1/service/setup', {
		remoteAddress: '10.82.0.1',
		payload: { token: setupToken, publicKey: pub(5) },
	});
	const { apiToken } = setup.json<{ apiToken: string }>();
	const opened = await call('POST', '/api/v1/service/session', {
		remoteAddress: '10.82.0.2',
		payload: { token: apiToken },
	});
	const session = opened.json<{ sessionToken: string }>().sessionToken;
	// A write on its list is not SA-RO: it reaches the route (K-PR without a
	// proof); one off its list is PV-SVC.
	expect(
		codeOf(await serviceCall(session, 'GET', '/api/v1/key-requests'))
	).toEqual([403, 'K-PR']);
	expect(
		codeOf(
			await call('POST', `/api/v1/vaults/${uuid7()}/items`, {
				payload: {
					id: uuid7(),
					itemKey: SEALED,
					itemKeyVersion: 1,
					vaultKeyVersion: 1,
					schemaVersion: 1,
					data: SEALED,
				},
				headers: { authorization: `Bearer ${session}` },
			})
		)
	).toEqual([403, 'PV-SVC']);
});

test('token sign-in is rate limited per token and address, 60 per minute', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const token = newToken();
	const other = newToken();
	await createToken(owner, orgId, id, token.body);
	await createToken(owner, orgId, id, other.body);
	const statuses: number[] = [];
	for (let i = 0; i < 60; i++) {
		statuses.push(
			(await tokenSession(token.signIn, '10.84.0.1')).statusCode
		);
	}
	expect(statuses).toEqual(Array(60).fill(201));
	const limited = await tokenSession(token.signIn, '10.84.0.1');
	expect(codeOf(limited)).toEqual([429, 'RL']);
	expect(limited.json().detail).toMatch(/^Too many sign-ins with this token/);
	expect(limited.headers['retry-after']).toBeDefined();
	// Another address keeps the token's sign-ins: nobody elsewhere uses
	// them up. Another token from the same address has its own.
	expect((await tokenSession(token.signIn, '10.84.0.2')).statusCode).toBe(
		201
	);
	expect((await tokenSession(other.signIn, '10.84.0.1')).statusCode).toBe(
		201
	);
});

test('an unknown token id answers like a known one with a wrong key, also at the limit', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const token = newToken();
	await createToken(owner, orgId, id, token.body);
	const known = { tokenId: token.id, authKey: newToken().authKey };
	const unknown = newToken().signIn;
	const answer = (response: Awaited<ReturnType<typeof tokenSession>>) => ({
		status: response.statusCode,
		body: response.json(),
		headers: Object.keys(response.headers)
			.filter((name) => name !== 'date')
			.sort(),
	});
	for (let i = 0; i <= 60; i++) {
		const a = answer(await tokenSession(known, '10.85.0.1'));
		const b = answer(await tokenSession(unknown, '10.85.0.2'));
		expect(a).toEqual(b);
		expect(a.status).toBe(i < 60 ? 401 : 429);
		expect(a.headers.some((name) => name.startsWith('x-ratelimit'))).toBe(
			false
		);
	}
});

test('every token sign-in counts against the address, 120 per minute', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const token = newToken();
	await createToken(owner, orgId, id, token.body);
	const statuses: number[] = [];
	for (let i = 0; i < 120; i++) {
		const signIn =
			i % 2
				? newToken().signIn
				: { tokenId: `not-a-uuid-${i}`, authKey: 'x' };
		statuses.push((await tokenSession(signIn, '10.83.0.1')).statusCode);
	}
	expect(statuses).toEqual(Array(120).fill(401));
	// A known token from that address too.
	const limited = await tokenSession(token.signIn, '10.83.0.1');
	expect(codeOf(limited)).toEqual([429, 'RL']);
	expect(limited.json().detail).toMatch(
		/^Too many sign-ins from this address/
	);
	expect(limited.headers['retry-after']).toBeDefined();
	expect((await tokenSession(token.signIn, '10.83.0.2')).statusCode).toBe(
		201
	);
});

test('a token keeps its 5 newest sessions', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	const token = newToken();
	await createToken(owner, orgId, id, token.body);
	const sessions: string[] = [];
	for (let i = 0; i < 6; i++) {
		const opened = await tokenSession(token.signIn);
		expect(opened.statusCode).toBe(201);
		sessions.push(opened.json<{ token: string }>().token);
	}
	expect(
		await prisma.session.count({ where: { serviceTokenId: token.id } })
	).toBe(5);
	expect(
		codeOf(await serviceCall(sessions[0], 'GET', '/api/v1/sync'))
	).toEqual([401, 'A-NA']);
	for (const session of sessions.slice(1)) {
		expect(
			(await serviceCall(session, 'GET', '/api/v1/sync')).statusCode
		).toBe(200);
	}
});

/// An admin of the org who holds the org key (or, with `holdsKey` false,
/// waits for it), with a fresh session.
async function admin(name: string, holdsKey = true) {
	const who = await account(name);
	const id = await join(owner, orgId, who, 'admin');
	await setMembershipKey(who, orgId, pub(5));
	if (holdsKey) await grantOrgKeys(owner);
	return { who, id };
}

/// A token of `accountId` made by `by`, with a session.
async function tokenBy(by: Who, accountId: string) {
	const token = newToken();
	expect(
		(await createToken(by, orgId, accountId, token.body)).statusCode
	).toBe(201);
	const opened = await tokenSession(token.signIn);
	return { token, session: opened.json<{ token: string }>().token };
}

const revoked = async (tokenId: string) =>
	(await prisma.serviceToken.findUniqueOrThrow({ where: { id: tokenId } }))
		.revokedAt !== null;
const exposed = async (accountId: string) =>
	(await prisma.userKeys.findUniqueOrThrow({ where: { userId: accountId } }))
		.keyExposedAt !== null;

test('a departing admin ends only the tokens they made, and flags the keys they could open', async () => {
	const a = await admin('anna');
	const b = await admin('ben');
	const first = await createServiceAccount(owner, orgId);
	const second = await createServiceAccount(b.who, orgId);
	const ofA = await tokenBy(a.who, first.id);
	const ofB = await tokenBy(b.who, first.id);

	expect((await removeMember(owner, orgId, a.id)).statusCode).toBe(200);

	expect(await revoked(ofA.token.id)).toBe(true);
	expect(await revoked(ofB.token.id)).toBe(false);
	expect(
		codeOf(await serviceCall(ofA.session, 'GET', '/api/v1/sync'))
	).toEqual([401, 'A-NA']);
	expect(
		(await serviceCall(ofB.session, 'GET', '/api/v1/sync')).statusCode
	).toBe(200);
	const audits = await prisma.auditEvent.findMany({
		where: { orgId, action: 'service_account.token.revoke' },
	});
	expect(audits).toMatchObject([
		{
			actorUserId: null,
			targetId: first.id,
			data: { tokenId: ofA.token.id, reason: 'creator-left' },
		},
	]);
	// Anna held the org key: every org-wrapped account key is exposed.
	const listed = await api('GET', base(), owner);
	expect(
		listed
			.json<{ keyExposedAt: string | null }[]>()
			.map((x) => x.keyExposedAt)
	).toEqual([expect.any(String), expect.any(String)]);
	expect(await exposed(second.id)).toBe(true);
});

test('a demotion ends the tokens the admin made', async () => {
	const a = await admin('anna');
	const { id } = await createServiceAccount(owner, orgId);
	const ofA = await tokenBy(a.who, id);
	const ofOwner = await tokenBy(owner, id);

	const demoted = await auth('organization/update-member-role', owner, {
		memberId: a.id,
		role: 'member',
		organizationId: orgId,
	});
	expect(demoted.statusCode).toBe(200);

	expect(await revoked(ofA.token.id)).toBe(true);
	expect(await revoked(ofOwner.token.id)).toBe(false);
	expect(await exposed(id)).toBe(true);
});

test('an admin still waiting for the org key ends the tokens and flags the accounts they made when leaving', async () => {
	const c = await admin('carl', false);
	expect(await prisma.orgKeyGrant.count({ where: { memberId: c.id } })).toBe(
		0
	);
	const theirs = await createServiceAccount(c.who, orgId);
	const other = await createServiceAccount(owner, orgId);
	const ofC = await tokenBy(c.who, theirs.id);

	expect((await removeMember(owner, orgId, c.id)).statusCode).toBe(200);

	expect(await revoked(ofC.token.id)).toBe(true);
	expect(await exposed(theirs.id)).toBe(true);
	// Without the org key they could not open the others.
	expect(await exposed(other.id)).toBe(false);
	expect(
		(await prisma.orgKey.findUniqueOrThrow({ where: { orgId } })).stale
	).toBe(false);
});

const rekey = (wraps?: { accountId: string; envelope: string }[]) =>
	memberId(orgId, owner).then((ownerId) =>
		api('POST', `/api/v1/orgs/${orgId}/keys/rekey`, owner, {
			keyId: 2,
			publicKey: pub(11),
			grants: [{ memberId: ownerId, keyId: 1, envelope: WRAP }],
			...(wraps && { serviceAccountWraps: wraps }),
		})
	);

test('an org key rotation re-wraps every automation account key (RO-SET)', async () => {
	const first = await createServiceAccount(owner, orgId);
	const second = await createServiceAccount(owner, orgId);
	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });

	const info = await api('GET', `/api/v1/orgs/${orgId}/keys/rekey`, owner);
	expect(info.statusCode).toBe(200);
	expect(
		info.json<{ serviceAccounts: { accountId: string }[] }>()
			.serviceAccounts
	).toEqual(
		[first.id, second.id]
			.sort()
			.map((accountId) => ({ accountId, orgKeyId: 1, envelope: WRAP }))
	);
	const REWRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';
	for (const wraps of [
		undefined,
		[{ accountId: first.id, envelope: REWRAP }],
		[
			{ accountId: first.id, envelope: REWRAP },
			{ accountId: first.id, envelope: REWRAP },
		],
	]) {
		expect(codeOf(await rekey(wraps))).toEqual([409, 'RO-SET']);
	}
	expect(
		(
			await rekey([
				{ accountId: first.id, envelope: REWRAP },
				{ accountId: second.id, envelope: REWRAP },
			])
		).statusCode
	).toBe(204);

	const listed = await api('GET', base(), owner);
	expect(listed.json<{ orgWrap: unknown }[]>().map((a) => a.orgWrap)).toEqual(
		[
			{ orgKeyId: 2, envelope: REWRAP },
			{ orgKeyId: 2, envelope: REWRAP },
		]
	);
	// New accounts wrap to the new key.
	expect(
		codeOf(
			await api('POST', base(), owner, {
				...body(),
				orgWrap: { orgKeyId: 1, envelope: WRAP },
			})
		)
	).toEqual([409, 'RO-VER']);
});

test('an orphaned org key rotation drops the automation account wraps', async () => {
	const { id } = await createServiceAccount(owner, orgId);
	await prisma.orgKeyGrant.deleteMany({ where: { orgId } });

	const info = await api('GET', `/api/v1/orgs/${orgId}/keys/rekey`, owner);
	expect(info.json()).toMatchObject({ orphaned: true, serviceAccounts: [] });
	expect((await rekey()).statusCode).toBe(204);
	expect(
		await prisma.userKeys.findUniqueOrThrow({ where: { userId: id } })
	).toMatchObject({ orgWrap: null, orgWrapKeyId: null });
});

test('service accounts do not count toward the 100 people of an org', async () => {
	// 50 automation accounts and 98 more people: 99 with the owner.
	const users = Array.from({ length: 148 }, (_, i) => ({
		id: randomUUID(),
		name: `filler ${i}`,
		email: `filler-${i}@example.com`,
		...(i < 50 && { serviceOrgId: orgId, serviceKind: 'automation' }),
	}));
	await prisma.user.createMany({ data: users });
	await prisma.member.createMany({
		data: users.map((u) => ({
			id: randomUUID(),
			organizationId: orgId,
			userId: u.id,
			role: 'member',
			createdAt: new Date(),
		})),
	});

	// The 100th person joins.
	await join(owner, orgId, await account('hundredth'), 'member');
	const extra = await account('extra');
	const invited = await auth('organization/invite-member', owner, {
		email: 'extra@example.com',
		role: 'member',
		organizationId: orgId,
	});
	expect(invited.statusCode).toBe(200);
	const accepted = await auth('organization/accept-invitation', extra, {
		invitationId: invited.json<{ id: string }>().id,
	});
	expect(accepted.statusCode).toBe(403);
});
