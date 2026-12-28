import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';

// WireCloud mode for this whole file: the fake runs before the app is loaded,
// since `globals.ts` reads the settings once.
const fake = await vi.hoisted(async () => {
	const { start } = await import('../helpers/fakeWireCloud');
	const started = await start();
	process.env.AUTH_MODE = 'wirecloud';
	process.env.WIRECLOUD_URL = started.url;
	process.env.WIRECLOUD_OIDC_CLIENT_ID = 'wirevault';
	process.env.WIRECLOUD_OIDC_CLIENT_SECRET = 'client-secret';
	return started;
});
// With SMTP for the emergency invitation (sendMail is mocked).
vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));
// `local mode is unaffected` turns `isWireCloud()` off for its checks; the
// app itself was started in WireCloud mode.
const mode = vi.hoisted(() => ({ local: false }));
vi.mock('../../src/globals', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/globals')>();
	return { ...actual, isWireCloud: () => !mode.local };
});

import { randomUUID } from 'node:crypto';
import prisma from '../../src/database';
import { getBlobStore } from '../../src/lib/storage';
import { call } from '../helpers/app';
import {
	SEALED,
	WRAP,
	type Who,
	api,
	createOrgVault,
	memberId,
	pub,
	resetDatabase,
	setKeys,
	setPolicy,
	uuid7,
} from '../helpers/org';
import { proven, signInThrough } from '../helpers/wirecloudSignIn';

/// Read-only suspension, plan limits and managed teams (phase 2e, task 5):
/// writes to a suspended organisation or private area are 409 WC-SUS,
/// growth past a plan limit is 409 WC-LIM, team changes in an organisation
/// from WireCloud are 403 WC-MG.

// Org vaults hold their organisation (onDelete Restrict): leave none behind
// for files that delete organisations only.
afterAll(async () => {
	await resetDatabase();
	await fake.stop();
});

beforeEach(async () => {
	await resetDatabase();
	await prisma.externalRef.deleteMany();
	await prisma.wcEvent.deleteMany();
	await prisma.wcSequence.deleteMany();
});
afterEach(() => {
	mode.local = false;
});

const T1 = { id: 'team-1', name: 'Ops' };
const RESEALED = 'wv1.xc20p.CCCC.DDDD';
const REWRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';
const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};

type Limits = { vaults?: number; items?: number; members?: number };
type Company = {
	company: string;
	name: string;
	tool_role: string;
	teams: { id: string; name: string }[];
	plan?: { key: string; limits: Limits };
};
const co = (
	company: string,
	role = 'member',
	teams: Company['teams'] = [],
	limits?: Limits
): Company => ({
	company,
	name: `Company ${company}`,
	tool_role: role,
	teams,
	...(limits && { plan: { key: 'plan', limits } }),
});

/// Signs `sub` in through the fake with these companies and private access
/// (`privateLimits`: its plan); a session that passed the proof.
async function person(
	sub: string,
	memberships: Company[],
	privateLimits?: Limits
): Promise<Who> {
	const signedIn = await signInThrough(fake, {
		sub,
		email: `${sub}@example.com`,
		name: sub,
		wc: {
			ver: 1,
			memberships,
			private_access: true,
			...(privateLimits && {
				private_plan: { key: 'plan', limits: privateLimits },
			}),
		},
	});
	expect(signedIn.location).toBe('/');
	const id = await refOf('user', sub);
	await proven(id);
	return { id, cookie: signedIn.cookie, name: sub };
}

const refOf = async (entityType: 'user' | 'org' | 'team', externalId: string) =>
	(
		await prisma.externalRef.findUniqueOrThrow({
			where: {
				entityType_issuer_externalId: {
					entityType,
					issuer: fake.url,
					externalId,
				},
			},
		})
	).localId;
const orgOf = (company: string) => refOf('org', company);

/// Sets the stored plan of an organisation or an account.
const plan = (
	where: { orgId: string } | { userId: string },
	data: { limits?: Limits; suspendedAt?: Date | null }
) =>
	prisma.wcPlan.upsert({
		where,
		create: { ...where, ...data },
		update: data,
	});

const codeOf = (response: {
	statusCode: number;
	json: () => { code?: string; details?: unknown };
}) => [response.statusCode, response.json().code, response.json().details];
const suspended = (scope: 'org' | 'private') => [409, 'WC-SUS', { scope }];
const limited = (limit: string, max: number) => [409, 'WC-LIM', { limit, max }];

const ifMatch = (revision: number) => ({ 'if-match': `"${revision}"` });
const privateVault = (who: Who, data = false) =>
	api('POST', '/api/v1/vaults', who, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		...(data && { data: true }),
	});
const postItem = (who: Who, vaultId: string, id = uuid7()) =>
	api('POST', `/api/v1/vaults/${vaultId}/items`, who, { id, ...ITEM });
const importItems = (
	who: Who,
	vaultId: string,
	count: number,
	extra: object = {}
) =>
	api('POST', `/api/v1/vaults/${vaultId}/items/import`, who, {
		items: Array.from({ length: count }, () => ({
			id: uuid7(),
			...ITEM,
			...extra,
		})),
	});
const trash = (who: Who, id: string, revision = 1) =>
	api('POST', `/api/v1/items/${id}/trash`, who, {}, ifMatch(revision));
const restore = (who: Who, id: string, revision = 2) =>
	api('POST', `/api/v1/items/${id}/restore`, who, {}, ifMatch(revision));
const itemCount = (vaultId: string) =>
	prisma.item.count({ where: { vaultId, deletedAt: null } });

async function created(response: { statusCode: number; json: () => unknown }) {
	expect(response.statusCode).toBe(201);
	return (response.json() as { id: string }).id;
}

/// Alice, owner of c1 with the org keys and an org vault.
async function orgSetup(limits?: Limits) {
	const alice = await person('alice', [co('c1', 'owner', [], limits)]);
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	const vaultId = await created(await createOrgVault(alice, orgId));
	return { alice, orgId, vaultId };
}

test('suspended org: read and export work, every listed write is 409 WC-SUS, rotation still works', async () => {
	const { alice, orgId, vaultId } = await orgSetup();
	const itemId = uuid7();
	expect((await postItem(alice, vaultId, itemId)).statusCode).toBe(201);
	const trashedId = uuid7();
	expect((await postItem(alice, vaultId, trashedId)).statusCode).toBe(201);
	expect((await trash(alice, trashedId)).statusCode).toBe(200);
	const ownGrant = await prisma.vaultGrant.findFirstOrThrow({
		where: { vaultId, granteeType: 'member' },
	});
	await plan({ orgId }, { suspendedAt: new Date() });

	// Reads and the export.
	expect((await api('GET', '/api/v1/sync', alice)).statusCode).toBe(200);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/history`, alice))
			.statusCode
	).toBe(200);
	expect(
		(await api('GET', `/api/v1/items/${itemId}/history`, alice)).statusCode
	).toBe(200);
	expect(
		(await api('GET', `/api/v1/vaults/${vaultId}/grants`, alice)).statusCode
	).toBe(200);

	const writes = {
		'vault create': () => createOrgVault(alice, orgId),
		'vault rename': () =>
			api(
				'PATCH',
				`/api/v1/vaults/${vaultId}`,
				alice,
				{ name: RESEALED },
				ifMatch(1)
			),
		'vault folders': () =>
			api(
				'PUT',
				`/api/v1/vaults/${vaultId}/folders`,
				alice,
				{ data: SEALED, keyVersion: 1 },
				ifMatch(0)
			),
		'vault delete': () =>
			api(
				'DELETE',
				`/api/v1/vaults/${vaultId}`,
				alice,
				undefined,
				ifMatch(1)
			),
		'item create': () => postItem(alice, vaultId),
		'item update': () =>
			api(
				'PUT',
				`/api/v1/items/${itemId}`,
				alice,
				{ data: RESEALED, schemaVersion: 1 },
				ifMatch(1)
			),
		'item trash': () => trash(alice, itemId),
		'item restore': () => restore(alice, trashedId),
		'item purge': () =>
			api(
				'DELETE',
				`/api/v1/items/${trashedId}`,
				alice,
				undefined,
				ifMatch(2)
			),
		import: () => importItems(alice, vaultId, 1),
		'grant create': () =>
			api('POST', `/api/v1/vaults/${vaultId}/grants`, alice, {
				memberId: ownGrant.granteeId,
				membershipKeyId: 1,
				role: 'read',
				keyVersion: 1,
				envelope: WRAP,
			}),
		'grant update': () =>
			api(
				'PATCH',
				`/api/v1/vaults/${vaultId}/grants/${ownGrant.id}`,
				alice,
				{ role: 'read' }
			),
		'grant revoke': () =>
			api(
				'DELETE',
				`/api/v1/vaults/${vaultId}/grants/${ownGrant.id}`,
				alice
			),
		'org meta': () =>
			api('PUT', `/api/v1/items/${itemId}/org-meta`, alice, {
				data: SEALED,
				itemKeyVersion: 1,
			}),
	};
	// One after another: each must meet the suspension, not a lock of the
	// one before.
	for (const [name, write] of Object.entries(writes)) {
		expect([name, ...codeOf(await write())]).toEqual([
			name,
			...suspended('org'),
		]);
	}
	expect(await prisma.vault.count({ where: { ownerOrgId: orgId } })).toBe(1);
	expect(await prisma.item.count({ where: { vaultId } })).toBe(2);
	expect(await prisma.itemOrgMeta.count()).toBe(0);
	expect(
		await prisma.vaultGrant.findUniqueOrThrow({
			where: { id: ownGrant.id },
		})
	).toMatchObject({ role: 'manage' });

	// Not blocked: per-user metadata, folders and the rotation.
	expect(
		(
			await api('PUT', `/api/v1/items/${itemId}/meta`, alice, {
				data: SEALED,
			})
		).statusCode
	).toBe(200);
	const folderId = uuid7();
	await prisma.folder.create({
		data: { id: folderId, userId: alice.id, name: SEALED },
	});
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/folders/${folderId}`,
				alice,
				undefined,
				ifMatch(1)
			)
		).statusCode
	).toBe(204);
	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, alice);
	expect(info.statusCode).toBe(200);
	const recipients = info.json<{
		recipients: {
			granteeType: string;
			granteeId: string;
			role: string;
			keyId: number;
		}[];
	}>().recipients;
	const started = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		alice,
		{
			fromVersion: 1,
			toVersion: 2,
			name: RESEALED,
			link: 'wv1.xc20p.EEEE.FFFF',
			grants: recipients.map((r) => ({ ...r, envelope: REWRAP })),
		}
	);
	expect(started.statusCode).toBe(204);
	const items = await prisma.item.findMany({ where: { vaultId } });
	const batch = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/items`,
		alice,
		{
			items: items.map((i) => ({
				id: i.id,
				revision: i.revision,
				itemKey: RESEALED,
				itemKeyVersion: 2,
				vaultKeyVersion: 2,
				data: RESEALED,
				history: [],
			})),
		}
	);
	expect(batch.statusCode).toBe(200);
	const done = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/complete`,
		alice,
		{ toVersion: 2 }
	);
	expect(done.statusCode).toBe(204);
	expect(
		(await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } }))
			.keyVersion
	).toBe(2);
});

test('a malformed org vault create is 400 before WC-SUS or WC-LIM', async () => {
	const { alice, orgId } = await orgSetup({ vaults: 1 });
	// D36 is on: the org grant is required.
	const withoutOrgGrant = () =>
		createOrgVault(alice, orgId, { orgGrant: false });
	expect(codeOf(await createOrgVault(alice, orgId))).toEqual(
		limited('vaults', 1)
	);
	expect((await withoutOrgGrant()).statusCode).toBe(400);
	await plan({ orgId }, { suspendedAt: new Date() });
	expect(codeOf(await createOrgVault(alice, orgId))).toEqual(
		suspended('org')
	);
	expect((await withoutOrgGrant()).statusCode).toBe(400);
});

test('suspended private: private writes 409, org writes fine', async () => {
	const { alice, vaultId: orgVault } = await orgSetup();
	const own = await created(await privateVault(alice));
	const itemId = uuid7();
	expect((await postItem(alice, own, itemId)).statusCode).toBe(201);
	const data = await created(await privateVault(alice, true));
	await plan({ userId: alice.id }, { suspendedAt: new Date() });

	expect(codeOf(await privateVault(alice))).toEqual(suspended('private'));
	expect(codeOf(await postItem(alice, own))).toEqual(suspended('private'));
	expect(codeOf(await trash(alice, itemId))).toEqual(suspended('private'));
	expect(
		codeOf(
			await api(
				'PUT',
				`/api/v1/vaults/${own}/folders`,
				alice,
				{ data: SEALED, keyVersion: 1 },
				ifMatch(0)
			)
		)
	).toEqual(suspended('private'));
	expect(
		codeOf(
			await api('PUT', `/api/v1/items/${itemId}/org-meta`, alice, {
				data: SEALED,
				itemKeyVersion: 1,
			})
		)
	).toEqual(suspended('private'));
	expect(codeOf(await importItems(alice, own, 2))).toEqual(
		suspended('private')
	);
	// The records of the own data vault too.
	expect(codeOf(await postItem(alice, data))).toEqual(suspended('private'));
	expect(await prisma.item.count({ where: { vaultId: own } })).toBe(1);

	expect((await postItem(alice, orgVault)).statusCode).toBe(201);
	expect((await importItems(alice, orgVault, 2)).statusCode).toBe(201);
	expect(await itemCount(orgVault)).toBe(3);
});

const putSend = (who: Who, id = randomUUID()) =>
	api('PUT', `/api/v1/sends/${id}`, who, Buffer.alloc(1000, 7), {
		'content-type': 'application/octet-stream',
		'x-wirevault-send-kind': 'file',
		'x-wirevault-send-meta': SEALED,
		'x-wirevault-send-expires-at': new Date(
			Date.now() + 86_400_000
		).toISOString(),
	});
const postRequest = (who: Who, vaultId: string) =>
	api('POST', '/api/v1/send-requests', who, {
		id: randomUUID(),
		vaultId,
		privateKey: SEALED,
		publicKeyHash: Buffer.alloc(32, 3).toString('base64'),
		expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
	});

test('suspended: no Sends, Reverse Send requests, emergency invitations or webhooks; deleting and switching off still work', async () => {
	const { alice, orgId, vaultId: orgVault } = await orgSetup();
	const own = await created(await privateVault(alice));
	// An account key: an emergency invitation needs one.
	const wrap = {
		kdfSalt: Buffer.alloc(16, 1).toString('base64'),
		kdfParams: { m: 65536, t: 3, p: 1 },
		envelope: SEALED,
	};
	expect(
		(
			await api('POST', '/api/v1/keys/me', alice, {
				publicKey: pub(5),
				password: wrap,
				recovery: Array.from({ length: 8 }, (_, i) => ({
					...wrap,
					label: `CODE${i}`,
				})),
			})
		).statusCode
	).toBe(201);
	const sendId = randomUUID();
	expect((await putSend(alice, sendId)).statusCode).toBe(201);
	const hooks = `/api/v1/orgs/${orgId}/webhooks`;
	vi.stubEnv('WEBHOOK_ALLOW_PRIVATE', '1');
	const addHook = () =>
		api('POST', hooks, alice, { url: 'https://127.0.0.1:9443/' });
	const hook = await created(await addHook());
	const enable = (enabled: boolean) =>
		api('PATCH', `${hooks}/${hook}`, alice, { enabled });

	// The org suspended: its requests and webhooks.
	await plan({ orgId }, { suspendedAt: new Date() });
	expect(codeOf(await postRequest(alice, orgVault))).toEqual(
		suspended('org')
	);
	expect(codeOf(await addHook())).toEqual(suspended('org'));
	expect(codeOf(await enable(true))).toEqual(suspended('org'));
	// A test event is a write to the outbox and an outbound request too.
	expect(codeOf(await api('POST', `${hooks}/${hook}/test`, alice))).toEqual(
		suspended('org')
	);
	expect(
		await prisma.webhookDelivery.count({
			where: { body: { contains: 'webhook.test' } },
		})
	).toBe(0);
	expect((await enable(false)).statusCode).toBe(204);
	expect((await api('DELETE', `${hooks}/${hook}`, alice)).statusCode).toBe(
		204
	);
	vi.unstubAllEnvs();
	// The own area still works.
	const ownRequest = await postRequest(alice, own);
	expect(ownRequest.statusCode).toBe(201);
	const requestId = ownRequest.json<{ id: string }>().id;

	// The private area suspended: Sends, requests, invitations.
	await plan({ orgId }, { suspendedAt: null });
	await plan({ userId: alice.id }, { suspendedAt: new Date() });
	// Refused before the body is stored: no blob is written, none to clean up.
	const put = vi.spyOn(getBlobStore(), 'put');
	expect(codeOf(await putSend(alice))).toEqual(suspended('private'));
	expect(put).not.toHaveBeenCalled();
	put.mockRestore();
	expect(codeOf(await postRequest(alice, own))).toEqual(suspended('private'));
	// An outside submission into the existing request is a write too: refused
	// before its body is stored.
	const putSub = vi.spyOn(getBlobStore(), 'put');
	expect(
		codeOf(
			await call(
				'PUT',
				`/api/v1/public/request/${requestId}/submissions/${randomUUID()}`,
				{
					remoteAddress: '10.77.0.1',
					payload: Buffer.alloc(100, 1),
					headers: {
						'content-type': 'application/octet-stream',
						'x-wirevault-submission-key': WRAP,
						'x-wirevault-submission-meta': SEALED,
					},
				}
			)
		)
	).toEqual(suspended('private'));
	expect(putSub).not.toHaveBeenCalled();
	putSub.mockRestore();
	// Into an org vault too: the submissions use the account's storage.
	expect(codeOf(await postRequest(alice, orgVault))).toEqual(
		suspended('private')
	);
	expect(
		codeOf(
			await api('POST', '/api/v1/emergency/contacts', alice, {
				email: 'trusted@example.com',
				kind: 'view',
				waitDays: 7,
			})
		)
	).toEqual(suspended('private'));
	expect(
		(await api('DELETE', `/api/v1/sends/${sendId}`, alice)).statusCode
	).toBe(204);
	expect(await prisma.send.count()).toBe(0);
	expect(await prisma.sendRequest.count()).toBe(1);
	expect(await prisma.emergencyContact.count()).toBe(0);
	expect(await prisma.webhook.count()).toBe(0);
});

test('vaults limit counts no data vaults', async () => {
	const alice = await person('alice', [], { vaults: 1 });
	// The data vault is not counted, in either order.
	await created(await privateVault(alice, true));
	await created(await privateVault(alice));
	expect(codeOf(await privateVault(alice))).toEqual(limited('vaults', 1));
	expect(await prisma.vault.count({ where: { ownerUserId: alice.id } })).toBe(
		2
	);
});

test('items limit: import of 15 at 30 of 40 is refused as a whole', async () => {
	const { alice, vaultId } = await orgSetup({ items: 40 });
	expect((await importItems(alice, vaultId, 30)).statusCode).toBe(201);

	expect(codeOf(await importItems(alice, vaultId, 15))).toEqual(
		limited('items', 40)
	);
	expect(await prisma.item.count({ where: { vaultId } })).toBe(30);

	// Exactly up to the limit is fine, then nothing more.
	expect((await importItems(alice, vaultId, 10)).statusCode).toBe(201);
	expect(codeOf(await postItem(alice, vaultId))).toEqual(
		limited('items', 40)
	);
	expect(await itemCount(vaultId)).toBe(40);
});

test('parallel creates pass no private items limit', async () => {
	const alice = await person('alice', [], { items: 3 });
	const own = await created(await privateVault(alice));
	// The account key row the private area locks.
	await prisma.userKeys.create({
		data: { userId: alice.id, publicKey: Buffer.alloc(32, 3) },
	});

	const responses = await Promise.all(
		Array.from({ length: 6 }, () => postItem(alice, own))
	);

	expect(responses.filter((r) => r.statusCode === 201)).toHaveLength(3);
	expect(await itemCount(own)).toBe(3);
});

test('a plan row belongs to exactly one of an organisation and an account', async () => {
	const alice = await person('alice', [co('c1', 'owner')]);
	const orgId = await orgOf('c1');
	expect(await prisma.wcPlan.count()).toBe(0);

	await expect(
		prisma.wcPlan.create({ data: { orgId, userId: alice.id } })
	).rejects.toThrow();
	await expect(prisma.wcPlan.create({ data: {} })).rejects.toThrow();
	expect(await prisma.wcPlan.count()).toBe(0);
});

test('move from private into an org counts against the org', async () => {
	const { alice, vaultId: orgVault } = await orgSetup({ items: 1 });
	const own = await created(await privateVault(alice));
	const moving = uuid7();
	expect((await postItem(alice, own, moving)).statusCode).toBe(201);
	expect((await postItem(alice, orgVault)).statusCode).toBe(201);

	// A move is a create in the target vault (then a purge of the source).
	expect(codeOf(await postItem(alice, orgVault))).toEqual(
		limited('items', 1)
	);
	expect(codeOf(await importItems(alice, orgVault, 1))).toEqual(
		limited('items', 1)
	);
	expect(await itemCount(orgVault)).toBe(1);
	// The private area has no plan: no limit there.
	expect((await postItem(alice, own)).statusCode).toBe(201);
});

test('restore from trash counts', async () => {
	const { alice, vaultId } = await orgSetup({ items: 1 });
	const first = uuid7();
	expect((await postItem(alice, vaultId, first)).statusCode).toBe(201);
	expect((await trash(alice, first)).statusCode).toBe(200);
	expect((await postItem(alice, vaultId)).statusCode).toBe(201);

	expect(codeOf(await restore(alice, first))).toEqual(limited('items', 1));
	expect(
		(await prisma.item.findUniqueOrThrow({ where: { id: first } }))
			.deletedAt
	).not.toBeNull();
});

test('trash does not count', async () => {
	const { alice, vaultId } = await orgSetup({ items: 2 });
	const first = uuid7();
	expect((await postItem(alice, vaultId, first)).statusCode).toBe(201);
	expect((await trash(alice, first)).statusCode).toBe(200);
	// Trashed entries of an import do not count either.
	expect(
		(await importItems(alice, vaultId, 3, { trashed: true })).statusCode
	).toBe(201);
	expect((await importItems(alice, vaultId, 2)).statusCode).toBe(201);
	expect(codeOf(await postItem(alice, vaultId))).toEqual(limited('items', 2));
});

test('limits lowered below usage delete nothing and refuse further growth', async () => {
	// The limits come with the contract of the sign-in.
	const { alice, orgId, vaultId } = await orgSetup({ vaults: 5, items: 10 });
	const ids = [uuid7(), uuid7(), uuid7()];
	for (const id of ids) {
		expect((await postItem(alice, vaultId, id)).statusCode).toBe(201);
	}
	await created(await createOrgVault(alice, orgId));
	await plan({ orgId }, { limits: { vaults: 1, items: 1 } });

	expect(await prisma.vault.count({ where: { ownerOrgId: orgId } })).toBe(2);
	expect(await itemCount(vaultId)).toBe(3);
	expect(codeOf(await postItem(alice, vaultId))).toEqual(limited('items', 1));
	expect(codeOf(await createOrgVault(alice, orgId))).toEqual(
		limited('vaults', 1)
	);
	// What exists can still change and shrink.
	expect(
		(
			await api(
				'PUT',
				`/api/v1/items/${ids[0]}`,
				alice,
				{ data: RESEALED, schemaVersion: 1 },
				ifMatch(1)
			)
		).statusCode
	).toBe(200);
	expect((await trash(alice, ids[1])).statusCode).toBe(200);
	expect(await itemCount(vaultId)).toBe(2);
});

test('managed team changes are 403 WC-MG, provisioner may join and leave', async () => {
	const alice = await person('alice', [co('c1', 'owner')]);
	const bob = await person('bob', [co('c1', 'member', [T1])]);
	const orgId = await orgOf('c1');
	const t1 = await refOf('team', T1.id);
	await setKeys(alice, orgId);
	const aliceId = await memberId(orgId, alice);
	const bobId = await memberId(orgId, bob);
	const managedError = [403, 'WC-MG'];
	const code = (r: { statusCode: number; json: () => { code?: string } }) => [
		r.statusCode,
		r.json().code,
	];

	expect(
		code(
			await api('POST', `/api/v1/orgs/${orgId}/teams`, alice, {
				id: uuid7(),
				name: 'Own',
				key: {
					keyId: 1,
					publicKey: pub(3),
					grants: [
						{
							granteeType: 'member',
							granteeId: aliceId,
							envelope: WRAP,
						},
					],
				},
			})
		)
	).toEqual(managedError);
	expect(
		code(await api('PATCH', `/api/v1/teams/${t1}`, alice, { name: 'X' }))
	).toEqual(managedError);
	expect(code(await api('DELETE', `/api/v1/teams/${t1}`, alice))).toEqual(
		managedError
	);
	expect(
		code(
			await api('POST', `/api/v1/teams/${t1}/members`, alice, {
				memberId: aliceId,
			})
		)
	).toEqual(managedError);
	expect(
		code(await api('DELETE', `/api/v1/teams/${t1}/members/${bobId}`, alice))
	).toEqual(managedError);
	// Leaving on one's own is a change of the members too.
	expect(
		code(await api('DELETE', `/api/v1/teams/${t1}/members/${bobId}`, bob))
	).toEqual(managedError);
	const team = await prisma.team.findUniqueOrThrow({ where: { id: t1 } });
	expect(team.name).toBe(T1.name);
	expect(
		(await prisma.teamMember.findMany({ where: { teamId: t1 } })).map(
			(m) => m.userId
		)
	).toEqual([bob.id]);

	const provisioner = await api(
		'POST',
		`/api/v1/orgs/${orgId}/provisioner`,
		alice
	);
	expect(provisioner.statusCode).toBe(201);
	const service = provisioner.json<{ memberId: string }>().memberId;
	expect(
		(
			await api('POST', `/api/v1/teams/${t1}/members`, alice, {
				memberId: service,
			})
		).statusCode
	).toBe(204);
	expect(await prisma.teamMember.count({ where: { teamId: t1 } })).toBe(2);
	expect(
		(await api('DELETE', `/api/v1/teams/${t1}/members/${service}`, alice))
			.statusCode
	).toBe(204);
	expect(await prisma.teamMember.count({ where: { teamId: t1 } })).toBe(1);

	const listed = await api('GET', `/api/v1/orgs/${orgId}/teams`, alice);
	expect(
		listed.json<{ id: string; managed: boolean }[]>().map((t) => t.managed)
	).toEqual([true, true]);
});

test('teams of an organisation not from WireCloud are managed: false', async () => {
	const alice = await person('alice', [co('c1', 'owner')]);
	const orgId = await orgOf('c1');
	await setKeys(alice, orgId);
	// Without its ref the organisation is WireVault's own.
	await prisma.externalRef.deleteMany({
		where: { entityType: 'org', localId: orgId },
	});

	const created = await api('POST', `/api/v1/orgs/${orgId}/teams`, alice, {
		id: uuid7(),
		name: 'Own',
		key: {
			keyId: 1,
			publicKey: pub(3),
			grants: [
				{
					granteeType: 'member',
					granteeId: await memberId(orgId, alice),
					envelope: WRAP,
				},
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect(created.statusCode).toBe(201);
	expect(created.json()).toMatchObject({ name: 'Own', managed: false });
	const listed = await api('GET', `/api/v1/orgs/${orgId}/teams`, alice);
	expect(listed.json<{ managed: boolean }[]>().map((t) => t.managed)).toEqual(
		[false, false]
	);
});

test('switching D36 off keeps a team key whose only holder is dormant', async () => {
	const alice = await person('alice', [co('c1', 'owner')]);
	await person('bob', [co('c1', 'member', [T1])]);
	const orgId = await orgOf('c1');
	const t1 = await refOf('team', T1.id);
	await setKeys(alice, orgId);
	const bobId = await prisma.member.findFirstOrThrow({
		where: { organizationId: orgId, role: 'member' },
	});
	await prisma.teamKey.create({
		data: { teamId: t1, keyId: 1, publicKey: Buffer.alloc(32, 7) },
	});
	for (const [granteeType, granteeId] of [
		['member', bobId.id],
		['org', orgId],
	]) {
		await prisma.teamKeyGrant.create({
			data: {
				teamId: t1,
				granteeType,
				granteeId,
				keyId: 1,
				envelope: WRAP,
			},
		});
	}
	const revoked = await call('POST', '/wc/v1/events', {
		payload: {
			events: [
				{
					id: randomUUID(),
					type: 'membership.revoked',
					sequence: 1,
					at: new Date().toISOString(),
					company: 'c1',
					account: 'bob',
				},
			],
		},
		headers: {
			authorization: `Bearer ${await fake.adminToken(['events:write'])}`,
		},
	});
	expect(revoked.json()).toMatchObject({ applied: 1 });

	expect((await setPolicy(alice, orgId, false)).statusCode).toBe(204);
	expect(await prisma.teamKey.count({ where: { teamId: t1 } })).toBe(1);
	expect(
		await prisma.teamKeyGrant.findMany({
			where: { teamId: t1 },
			select: { granteeType: true, granteeId: true },
		})
	).toEqual([{ granteeType: 'dormant', granteeId: bobId.id }]);
});

test('sync reports wirecloud state', async () => {
	await person('alice', [co('c2', 'owner', [], { members: 1 })]);
	const bob = await person(
		'bob',
		[
			co('c1', 'owner', [T1], { vaults: 5 }),
			co('c2', 'member', [], { members: 1 }),
		],
		{ items: 7 }
	);
	const c1 = await orgOf('c1');
	const c2 = await orgOf('c2');
	await plan({ orgId: c1 }, { suspendedAt: new Date() });
	await plan({ userId: bob.id }, { suspendedAt: new Date() });

	const response = await api('GET', '/api/v1/sync', bob);
	expect(response.statusCode).toBe(200);
	const body = response.json<{
		orgs: {
			id: string;
			wirecloud?: unknown;
			teams: { kind: string; managed?: boolean }[];
		}[];
		wirecloud?: unknown;
	}>();
	expect(body.orgs.map((o) => [o.id, o.wirecloud])).toEqual([
		[c1, { managed: true, suspended: true, limits: { vaults: 5 } }],
	]);
	// T1 (no all-members team yet: the org has no keys).
	expect(body.orgs[0].teams.map((t) => [t.kind, t.managed])).toEqual([
		['custom', true],
	]);
	expect(body.wirecloud).toEqual({
		privateSuspended: true,
		privateLimits: { items: 7 },
		refusedOrgs: [{ orgId: c2, name: 'Company c2' }],
	});
});

test('local mode is unaffected', async () => {
	const { alice, orgId, vaultId } = await orgSetup();
	const bob = await person('bob', [co('c1', 'member', [T1])]);
	const t1 = await refOf('team', T1.id);
	const zero = { vaults: 0, items: 0 };
	await plan({ orgId }, { limits: zero, suspendedAt: new Date() });
	await plan({ userId: alice.id }, { limits: zero, suspendedAt: new Date() });
	mode.local = true;

	expect((await createOrgVault(alice, orgId)).statusCode).toBe(201);
	expect((await postItem(alice, vaultId)).statusCode).toBe(201);
	expect((await importItems(alice, vaultId, 2)).statusCode).toBe(201);
	const own = await created(await privateVault(alice));
	expect((await postItem(alice, own)).statusCode).toBe(201);
	expect(
		(await api('PATCH', `/api/v1/teams/${t1}`, alice, { name: 'X' }))
			.statusCode
	).toBe(204);
	expect(
		(
			await api(
				'DELETE',
				`/api/v1/teams/${t1}/members/${await memberId(orgId, bob)}`,
				bob
			)
		).statusCode
	).toBe(204);

	const teams = await api('GET', `/api/v1/orgs/${orgId}/teams`, alice);
	expect(teams.json<object[]>().every((t) => !('managed' in t))).toBe(true);
	const sync = await api('GET', '/api/v1/sync', alice);
	const body = sync.json<{ orgs: { teams: object[] }[] }>();
	expect('wirecloud' in body).toBe(false);
	expect(body.orgs.every((o) => !('wirecloud' in o))).toBe(true);
	const synced = body.orgs.flatMap((o) => o.teams);
	expect(synced.length).toBeGreaterThan(0);
	expect(synced.every((t) => !('managed' in t))).toBe(true);
});
