import { beforeEach, expect, test } from 'vitest';
import prisma from '../../src/database';
import { createOwnMembershipKey } from '../../src/services/OrgKeyService';
import { start as startRotation } from '../../src/services/RotationService';
import { create as createVault } from '../../src/services/VaultService';
import { call } from '../helpers/app';
import { cookies } from '../helpers/authFlow';
import { proofUser } from '../helpers/proof';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	createOrg,
	createOrgVault,
	join,
	memberId,
	pub,
	resetDatabase,
	setKeys,
	uuid7,
} from '../helpers/org';
import { waitForStatement } from '../helpers/locks';

/// Restoring the data of a sealed account key, deleting it, deleting a
/// locked private vault and rotating the account key (phase 2c, task 4).

const NEW_WRAP = 'wv1.x25519-xc20p.AAAA.BBBB.DDDD';
const NEW_SEALED = 'wv1.xc20p.AAAA.CCCC';
// The user data key is sealed, not wrapped to a public key.
const DATA_KEY_WRAP = 'wv1.xc20p.AAAA.DDDD';
// The account key a rotate switches to, with its side of the proof.
const nextKey = proofUser();
const NEXT_PUB = nextKey.userPublic.toString('base64');

const codeOf = (r: { statusCode: number; json: () => { code?: string } }) => [
	r.statusCode,
	r.json().code,
];

const b64 = (bytes: number) => Buffer.alloc(bytes, 1).toString('base64');
const wrap = (label?: string) => ({
	kdfSalt: b64(16),
	kdfParams: { m: 65536, t: 3, p: 1 },
	envelope: SEALED,
	...(label ? { label } : {}),
});
const wraps = () => ({
	password: wrap(),
	recovery: Array.from({ length: 8 }, (_, i) => wrap(`CODE${i}`)),
});

/// A signed-in account with account key 1 and an unlocked session.
async function user(name: string) {
	const who = await account(name);
	const created = await api('POST', '/api/v1/keys/me', who, {
		publicKey: pub(5),
		...wraps(),
	});
	expect(created.statusCode).toBe(201);
	return who;
}

/// What an approved recovery leaves (RecoveryService.activatePending): the
/// active key sealed with its wraps, the next one active and proven.
async function seal(who: Who) {
	const key = await prisma.userKeys.findUniqueOrThrow({
		where: { userId: who.id },
	});
	await prisma.inactiveUserKey.create({
		data: {
			userId: who.id,
			keyId: key.keyId,
			state: 'sealed',
			publicKey: key.publicKey,
		},
	});
	await prisma.userKeyWrap.updateMany({
		where: { userId: who.id },
		data: { state: 'sealed' },
	});
	await prisma.userKeys.update({
		where: { userId: who.id },
		data: {
			keyId: key.keyId + 1,
			publicKey: Buffer.from(pub(6), 'base64'),
		},
	});
	await prisma.sessionKeyProof.updateMany({
		where: { session: { userId: who.id } },
		data: { keyId: key.keyId + 1 },
	});
	return key.keyId;
}

async function privateVault(who: Who) {
	const id = uuid7();
	const created = await api('POST', '/api/v1/vaults', who, {
		id,
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	expect(created.statusCode).toBe(201);
	return id;
}

/// An item with one history entry and the user's meta.
async function item(who: Who, vaultId: string) {
	const id = uuid7();
	await prisma.item.create({
		data: {
			id,
			vaultId,
			itemKey: SEALED,
			vaultKeyVersion: 1,
			schemaVersion: 1,
			data: SEALED,
			history: {
				create: {
					revision: 1,
					itemKeyVersion: 1,
					schemaVersion: 1,
					data: SEALED,
				},
			},
			userMeta: { create: { userId: who.id, data: SEALED } },
		},
	});
	return id;
}

async function folder(who: Who) {
	const id = uuid7();
	await prisma.folder.create({ data: { id, userId: who.id, name: SEALED } });
	return id;
}

let signIns = 0;

/// A second signed-in, unlocked session of `who`; its cookie.
async function secondSession(who: Who) {
	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: `10.15.0.${++signIns}`,
		payload: {
			email: `${who.name}@example.com`,
			password: 'correct horse',
		},
	});
	expect(signedIn.statusCode).toBe(200);
	const key = await prisma.userKeys.findUniqueOrThrow({
		where: { userId: who.id },
	});
	const session = await prisma.session.findFirstOrThrow({
		where: { userId: who.id },
		orderBy: { createdAt: 'desc' },
	});
	await prisma.sessionKeyProof.create({
		data: {
			sessionId: session.id,
			verifiedAt: new Date(),
			keyId: key.keyId,
		},
	});
	return { ...who, cookie: cookies(signedIn) };
}

type Merge = {
	grants?: { vaultId: string; keyVersion: number; envelope: string }[];
	membershipKeys?: { memberId: string; keyId: number; privateWrap: string }[];
	folders?: { id: string; name: string; revision: number }[];
	metas?: { itemId: string; data: string; revision: number }[];
	sends?: { id: string; ownerMeta: string }[];
	requests?: { id: string; privateKey: string; ownerMeta: string | null }[];
};
const merge = (who: Who, keyId: number, body: Merge) =>
	api('POST', `/api/v1/keys/me/sealed/${keyId}/merge`, who, {
		grants: [],
		membershipKeys: [],
		folders: [],
		metas: [],
		...body,
	});
const envelopes = (who: Who) => api('GET', '/api/v1/keys/me/envelopes', who);
const dropSealed = (who: Who, keyId: number) =>
	api('DELETE', `/api/v1/keys/me/sealed/${keyId}`, who);
const deleteVault = (who: Who, id: string, query = '') =>
	api('DELETE', `/api/v1/vaults/${id}${query}`, who, undefined, {
		'if-match': '"1"',
	});

const rotation = (who: Who, vaultId: string) =>
	api('GET', `/api/v1/vaults/${vaultId}/rotation`, who);

/// Starts the vault rotation 1 → 2 with the exact recipient set.
async function startVaultRotation(who: Who, vaultId: string) {
	const info = await rotation(who, vaultId);
	expect(info.statusCode).toBe(200);
	const { recipients } = info.json<{
		recipients: {
			granteeType: string;
			granteeId: string;
			role: string;
			keyId: number;
		}[];
	}>();
	const started = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation`,
		who,
		{
			fromVersion: 1,
			toVersion: 2,
			name: NEW_SEALED,
			link: NEW_SEALED,
			grants: recipients.map((r) => ({
				granteeType: r.granteeType,
				granteeId: r.granteeId,
				role: r.role,
				keyId: r.keyId,
				envelope: NEW_WRAP,
			})),
		}
	);
	expect(started.statusCode).toBe(204);
	return recipients;
}

type Rotate = {
	keyId?: number;
	grants: { vaultId: string; keyVersion: number; envelope: string }[];
	membershipKeys: { memberId: string; keyId: number; privateWrap: string }[];
};
const rotate = (who: Who, body: Rotate) =>
	api('POST', '/api/v1/keys/me/rotate', who, {
		keyId: 2,
		publicKey: NEXT_PUB,
		...wraps(),
		password: { ...wrap(), envelope: NEW_SEALED },
		dataKeyWrap: DATA_KEY_WRAP,
		...body,
	});

/// Answers a fresh key challenge of `who`'s session with `keys`.
async function prove(who: Who, keys = nextKey) {
	const challenge = (
		await api('POST', '/api/v1/keys/me/proof/challenge', who)
	).json<{ id: string; serverPublicKey: string; nonce: string }>();
	return api('POST', '/api/v1/keys/me/proof', who, {
		id: challenge.id,
		tag: keys.userTag(challenge.serverPublicKey, challenge.nonce),
	});
}

const audits = (action: string) =>
	prisma.auditEvent.findMany({ where: { action } });

/// The own user grants and membership keys, re-wrapped.
async function fullSet(who: Who) {
	const body = (await envelopes(who)).json<{
		grants: { vaultId: string; keyVersion: number }[];
		membershipKeys: { memberId: string; keyId: number }[];
	}>();
	return {
		grants: body.grants.map((g) => ({
			vaultId: g.vaultId,
			keyVersion: g.keyVersion,
			envelope: NEW_WRAP,
		})),
		membershipKeys: body.membershipKeys.map((m) => ({
			memberId: m.memberId,
			keyId: m.keyId,
			privateWrap: NEW_WRAP,
		})),
	};
}

beforeEach(resetDatabase);

test('merge re-wraps own user grants, membership keys, folders and metas of a sealed key in batches; foreign ids are 404; folders and metas get a new revision', async () => {
	const me = await user('me');
	const other = await user('other');
	const vaultId = await privateVault(me);
	const itemId = await item(me, vaultId);
	const folderId = await folder(me);
	const orgId = await createOrg(me);
	await setKeys(me, orgId);
	const mine = await memberId(orgId, me);
	const foreignVault = await privateVault(other);
	const foreignOrg = await createOrg(other);
	await setKeys(other, foreignOrg);
	const foreignMember = await memberId(foreignOrg, other);
	const foreignFolder = await folder(other);
	const foreignItem = await item(other, foreignVault);
	const keyId = await seal(me);

	const listed = await envelopes(me);
	expect(listed.statusCode).toBe(200);
	expect(listed.json()).toEqual({
		grants: [{ vaultId, keyVersion: 1, envelope: WRAP }],
		membershipKeys: [
			{ memberId: mine, orgId, keyId: 1, privateWrap: WRAP },
		],
	});

	const grant = { vaultId, keyVersion: 1, envelope: NEW_WRAP };
	expect(
		codeOf(
			await merge(me, keyId, {
				grants: [{ ...grant, vaultId: foreignVault }],
			})
		)
	).toEqual([404, 'VA-NF']);
	expect(
		codeOf(
			await merge(me, keyId, {
				membershipKeys: [
					{
						memberId: foreignMember,
						keyId: 1,
						privateWrap: NEW_WRAP,
					},
				],
			})
		)
	).toEqual([404, 'K-NF']);
	// Rotated since the client read it: K-SET, nothing changes.
	expect(
		codeOf(
			await merge(me, keyId, {
				grants: [{ vaultId, keyVersion: 1, envelope: NEW_WRAP }],
				membershipKeys: [
					{ memberId: mine, keyId: 2, privateWrap: NEW_WRAP },
				],
			})
		)
	).toEqual([409, 'K-SET']);
	expect(
		await prisma.membershipKey.findUniqueOrThrow({
			where: { memberId: mine },
		})
	).toMatchObject({ keyId: 1, privateWrap: WRAP });
	expect(
		(await prisma.vaultGrant.findFirstOrThrow({ where: { vaultId } }))
			.envelope
	).toBe(WRAP);
	expect(
		codeOf(
			await merge(me, keyId, {
				folders: [{ id: foreignFolder, name: NEW_SEALED, revision: 1 }],
			})
		)
	).toEqual([404, 'F-NF']);
	expect(
		codeOf(
			await merge(me, keyId, {
				metas: [{ itemId: foreignItem, data: NEW_SEALED, revision: 1 }],
			})
		)
	).toEqual([404, 'IT-NF']);
	// Changed since the client read it (other revision): S-CF, nothing
	// changes, the grant before it included.
	for (const changed of [
		{ folders: [{ id: folderId, name: NEW_SEALED, revision: 2 }] },
		{ metas: [{ itemId, data: NEW_SEALED, revision: 2 }] },
	]) {
		expect(
			codeOf(await merge(me, keyId, { grants: [grant], ...changed }))
		).toEqual([409, 'S-CF']);
	}
	expect(
		(await prisma.vaultGrant.findFirstOrThrow({ where: { vaultId } }))
			.envelope
	).toBe(WRAP);
	expect(
		await prisma.folder.findUniqueOrThrow({ where: { id: folderId } })
	).toMatchObject({ revision: 1 });
	// A failed batch changes nothing, a foreign entry after an own one included.
	expect(
		(
			await merge(me, keyId, {
				grants: [grant, { ...grant, vaultId: foreignVault }],
			})
		).statusCode
	).toBe(404);
	expect(
		(await prisma.vaultGrant.findFirstOrThrow({ where: { vaultId } }))
			.envelope
	).toBe(WRAP);
	// More than 500 entries in all.
	expect(
		codeOf(
			await merge(me, keyId, {
				grants: Array.from({ length: 300 }, () => grant),
				metas: Array.from({ length: 201 }, () => ({
					itemId,
					data: NEW_SEALED,
					revision: 1,
				})),
			})
		)
	).toEqual([400, 'V-IP']);
	expect(await audits('user.key.restore')).toHaveLength(0);

	// Two batches.
	expect(
		(
			await merge(me, keyId, {
				grants: [grant],
				membershipKeys: [
					{ memberId: mine, keyId: 1, privateWrap: NEW_WRAP },
				],
			})
		).statusCode
	).toBe(204);
	expect(
		(
			await merge(me, keyId, {
				folders: [{ id: folderId, name: NEW_SEALED, revision: 1 }],
				metas: [{ itemId, data: NEW_SEALED, revision: 1 }],
			})
		).statusCode
	).toBe(204);

	expect(await envelopes(me).then((r) => r.json())).toMatchObject({
		grants: [{ vaultId, keyVersion: 1, envelope: NEW_WRAP }],
		membershipKeys: [{ memberId: mine, privateWrap: NEW_WRAP }],
	});
	expect(
		await prisma.folder.findUniqueOrThrow({ where: { id: folderId } })
	).toMatchObject({ name: NEW_SEALED, revision: 2 });
	expect(
		await prisma.itemUserMeta.findUniqueOrThrow({
			where: { userId_itemId: { userId: me.id, itemId } },
		})
	).toMatchObject({ data: NEW_SEALED, revision: 2 });
	// Foreign objects untouched.
	expect(
		(
			await prisma.vaultGrant.findFirstOrThrow({
				where: { vaultId: foreignVault },
			})
		).envelope
	).toBe(WRAP);
	expect(
		(
			await prisma.membershipKey.findUniqueOrThrow({
				where: { memberId: foreignMember },
			})
		).privateWrap
	).toBe(WRAP);
	// Once per key, at the first batch.
	const events = await audits('user.key.restore');
	expect(events).toHaveLength(1);
	expect(events[0]).toMatchObject({
		orgId: null,
		actorUserId: me.id,
		data: { keyId },
	});
});

test('merge re-seals the own Sends and Reverse Send requests; foreign or gone ones stay as they are', async () => {
	const me = await user('me');
	const other = await user('other');
	const vaultId = await privateVault(me);
	const later = new Date(Date.now() + 86_400_000);
	const send = (ownerId: string) =>
		prisma.send.create({
			data: {
				id: crypto.randomUUID(),
				ownerId,
				kind: 'text',
				blobId: crypto.randomUUID(),
				size: 1,
				meta: SEALED,
				ownerMeta: SEALED,
				expiresAt: later,
			},
		});
	const request = (ownerId: string) =>
		prisma.sendRequest.create({
			data: {
				id: crypto.randomUUID(),
				ownerId,
				vaultId,
				privateKey: SEALED,
				ownerMeta: SEALED,
				publicKeyHash: Buffer.alloc(32, 3),
				expiresAt: later,
			},
		});
	const [mySend, foreignSend] = [await send(me.id), await send(other.id)];
	const [myRequest, foreignRequest] = [
		await request(me.id),
		await request(other.id),
	];
	const keyId = await seal(me);

	const merged = await merge(me, keyId, {
		sends: [mySend, foreignSend, { id: crypto.randomUUID() }].map(
			({ id }) => ({ id, ownerMeta: NEW_SEALED })
		),
		requests: [myRequest, foreignRequest].map(({ id }) => ({
			id,
			privateKey: NEW_SEALED,
			ownerMeta: null,
		})),
	});
	expect(merged.statusCode).toBe(204);
	const sends = await prisma.send.findMany({ orderBy: { ownerId: 'asc' } });
	expect(Object.fromEntries(sends.map((x) => [x.id, x.ownerMeta]))).toEqual({
		[mySend.id]: NEW_SEALED,
		[foreignSend.id]: SEALED,
	});
	const requests = await prisma.sendRequest.findMany();
	expect(
		Object.fromEntries(
			requests.map((r) => [r.id, [r.privateKey, r.ownerMeta]])
		)
	).toEqual({
		[myRequest.id]: [NEW_SEALED, null],
		[foreignRequest.id]: [SEALED, SEALED],
	});
});

test('merge is idempotent for wraps; a meta sent twice is a conflict the second time', async () => {
	const me = await user('me');
	const vaultId = await privateVault(me);
	const itemId = await item(me, vaultId);
	const keyId = await seal(me);
	const grants = [{ vaultId, keyVersion: 1, envelope: NEW_WRAP }];
	const metas = [{ itemId, data: NEW_SEALED, revision: 1 }];

	expect((await merge(me, keyId, { grants, metas })).statusCode).toBe(204);
	expect((await merge(me, keyId, { grants })).statusCode).toBe(204);
	expect(codeOf(await merge(me, keyId, { metas }))).toEqual([409, 'S-CF']);

	expect(
		(await prisma.vaultGrant.findFirstOrThrow({ where: { vaultId } }))
			.envelope
	).toBe(NEW_WRAP);
	expect(
		await prisma.itemUserMeta.findUniqueOrThrow({
			where: { userId_itemId: { userId: me.id, itemId } },
		})
	).toMatchObject({ data: NEW_SEALED, revision: 2 });
	expect(await audits('user.key.restore')).toHaveLength(1);
});

test('deleting the sealed key removes it with its wraps; merge afterwards is K-NF', async () => {
	const me = await user('me');
	const vaultId = await privateVault(me);
	const keyId = await seal(me);
	const batch = { grants: [{ vaultId, keyVersion: 1, envelope: NEW_WRAP }] };

	expect(codeOf(await merge(me, keyId + 1, batch))).toEqual([404, 'K-NF']);
	expect(codeOf(await dropSealed(me, keyId + 1))).toEqual([404, 'K-NF']);
	// Without the proof of the active key.
	await prisma.sessionKeyProof.updateMany({
		where: { session: { userId: me.id } },
		data: { keyId },
	});
	expect(codeOf(await dropSealed(me, keyId))).toEqual([403, 'K-PR']);
	expect(codeOf(await merge(me, keyId, batch))).toEqual([403, 'K-PR']);
	await prisma.sessionKeyProof.updateMany({
		where: { session: { userId: me.id } },
		data: { keyId: keyId + 1 },
	});
	// Only with a fresh sign-in.
	await prisma.session.updateMany({
		where: { userId: me.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	expect(codeOf(await dropSealed(me, keyId))).toEqual([403, 'A-RA']);
	await prisma.session.updateMany({
		where: { userId: me.id },
		data: { createdAt: new Date() },
	});

	expect((await dropSealed(me, keyId)).statusCode).toBe(204);

	expect(await prisma.inactiveUserKey.count()).toBe(0);
	expect(
		await prisma.userKeyWrap.count({ where: { userId: me.id, keyId } })
	).toBe(0);
	expect(codeOf(await merge(me, keyId, batch))).toEqual([404, 'K-NF']);
	expect(codeOf(await dropSealed(me, keyId))).toEqual([404, 'K-NF']);
	expect(await audits('user.key.sealed.delete')).toMatchObject([
		{ orgId: null, actorUserId: me.id, data: { keyId } },
	]);
});

test('a private vault deletes with its items via withItems=1; an org vault still answers VA-NE', async () => {
	const me = await user('me');
	const vaultId = await privateVault(me);
	const itemId = await item(me, vaultId);
	const orgId = await createOrg(me);
	await setKeys(me, orgId);
	const orgVault = await createOrgVault(me, orgId);
	expect(orgVault.statusCode).toBe(201);
	const orgVaultId = orgVault.json<{ id: string }>().id;
	await item(me, orgVaultId);

	expect(codeOf(await deleteVault(me, vaultId))).toEqual([409, 'VA-NE']);
	expect(codeOf(await deleteVault(me, orgVaultId, '?withItems=1'))).toEqual([
		409,
		'VA-NE',
	]);

	expect((await deleteVault(me, vaultId, '?withItems=1')).statusCode).toBe(
		204
	);

	expect(await prisma.vault.findUnique({ where: { id: vaultId } })).toBe(
		null
	);
	expect(await prisma.item.findUnique({ where: { id: itemId } })).toBe(null);
	expect(await prisma.itemHistory.count({ where: { itemId } })).toBe(0);
	expect(await prisma.itemUserMeta.count({ where: { itemId } })).toBe(0);
	expect(
		await prisma.vault.findUnique({ where: { id: orgVaultId } })
	).not.toBe(null);
});

test('rotate swaps the key, password and recovery wraps, the data key wrap, every own user grant and membership wrap in one transaction', async () => {
	const me = await user('me');
	const other = await user('other');
	const vaultId = await privateVault(me);
	const second = await privateVault(me);
	const orgId = await createOrg(me);
	await setKeys(me, orgId);
	const mine = await memberId(orgId, me);
	const foreignVault = await privateVault(other);
	// While a vault rotation runs, the grants of both versions count.
	await startVaultRotation(me, vaultId);
	const before = await prisma.userKeyWrap.findMany({
		where: { userId: me.id },
	});

	const set = await fullSet(me);
	expect(set.grants).toHaveLength(3);
	expect((await rotate(me, set)).statusCode).toBe(204);

	const keys = (await api('GET', '/api/v1/keys/me', me)).json<{
		wraps: { type: string; envelope: string }[];
	}>();
	expect(keys).toMatchObject({
		keyId: 2,
		publicKey: NEXT_PUB,
		dataKeyWrap: DATA_KEY_WRAP,
		sealed: [],
		pending: null,
	});
	expect(keys.wraps).toHaveLength(9);
	expect(keys.wraps.find((w) => w.type === 'password')?.envelope).toBe(
		NEW_SEALED
	);
	// The old wraps are gone, not sealed.
	expect(
		await prisma.userKeyWrap.count({
			where: { id: { in: before.map((w) => w.id) } },
		})
	).toBe(0);
	expect(
		await prisma.userKeyWrap.count({ where: { userId: me.id, keyId: 2 } })
	).toBe(9);
	expect(await prisma.inactiveUserKey.count()).toBe(0);
	const grants = await prisma.vaultGrant.findMany({
		where: { granteeType: 'user', granteeId: me.id },
	});
	expect(grants).toHaveLength(3);
	expect(grants.every((g) => g.envelope === NEW_WRAP)).toBe(true);
	expect(new Set(grants.map((g) => g.vaultId))).toEqual(
		new Set([vaultId, second])
	);
	expect(
		(
			await prisma.membershipKey.findUniqueOrThrow({
				where: { memberId: mine },
			})
		).privateWrap
	).toBe(NEW_WRAP);
	expect(
		(
			await prisma.vaultGrant.findFirstOrThrow({
				where: { vaultId: foreignVault },
			})
		).envelope
	).toBe(WRAP);
	expect(await audits('user.key.rotate')).toMatchObject([
		{ orgId: null, actorUserId: me.id, data: { keyId: 2 } },
	]);
});

test('rotate refuses an incomplete or foreign set (K-SET), a wrong key id (K-VER), a pending (K-PEND) or sealed key (K-SEAL), and changes nothing', async () => {
	const me = await user('me');
	const other = await user('other');
	await privateVault(me);
	await privateVault(me);
	const orgId = await createOrg(me);
	await setKeys(me, orgId);
	const foreignVault = await privateVault(other);
	const foreignOrg = await createOrg(other);
	await setKeys(other, foreignOrg);
	const foreignMember = await memberId(foreignOrg, other);
	const set = await fullSet(me);

	const snapshot = async () => ({
		keys: await prisma.userKeys.findMany(),
		wraps: await prisma.userKeyWrap.findMany({ orderBy: { id: 'asc' } }),
		grants: await prisma.vaultGrant.findMany({ orderBy: { id: 'asc' } }),
		membership: await prisma.membershipKey.findMany({
			orderBy: { memberId: 'asc' },
		}),
		vaults: await prisma.vault.findMany({ orderBy: { id: 'asc' } }),
		proofs: await prisma.sessionKeyProof.findMany({
			orderBy: { sessionId: 'asc' },
		}),
	});
	const before = await snapshot();

	const foreignGrant = {
		vaultId: foreignVault,
		keyVersion: 1,
		envelope: NEW_WRAP,
	};
	for (const body of [
		{ ...set, grants: set.grants.slice(1) },
		{ ...set, grants: [...set.grants.slice(1), foreignGrant] },
		{ ...set, grants: [...set.grants, foreignGrant] },
		{ ...set, grants: [set.grants[0], set.grants[0]] },
		{ ...set, membershipKeys: [] },
		{
			...set,
			membershipKeys: [
				{ memberId: foreignMember, keyId: 1, privateWrap: NEW_WRAP },
			],
		},
		// A membership key rotated since the envelopes were read: its wrap
		// would hold the old private key.
		{
			...set,
			membershipKeys: set.membershipKeys.map((m) => ({
				...m,
				keyId: m.keyId + 1,
			})),
		},
	]) {
		expect(codeOf(await rotate(me, body))).toEqual([409, 'K-SET']);
	}
	// More grants than one rotate takes.
	expect(
		(
			await rotate(me, {
				...set,
				grants: Array.from({ length: 2001 }, () => set.grants[0]),
			})
		).statusCode
	).toBe(413);
	expect(codeOf(await rotate(me, { ...set, keyId: 3 }))).toEqual([
		409,
		'K-VER',
	]);
	expect(codeOf(await rotate(me, { ...set, keyId: 1 }))).toEqual([
		409,
		'K-VER',
	]);

	const pending = await api('PUT', '/api/v1/keys/me/pending', me, {
		keyId: 2,
		publicKey: pub(7),
		...wraps(),
		dataKeyWrap: DATA_KEY_WRAP,
	});
	expect(pending.statusCode).toBe(201);
	expect(codeOf(await rotate(me, set))).toEqual([409, 'K-PEND']);
	expect(
		(await api('DELETE', '/api/v1/keys/me/pending', me)).statusCode
	).toBe(204);

	// Only with a fresh sign-in and the proof of the active key.
	await prisma.session.updateMany({
		where: { userId: me.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	expect(codeOf(await rotate(me, set))).toEqual([403, 'A-RA']);
	await prisma.session.updateMany({
		where: { userId: me.id },
		data: { createdAt: new Date() },
	});
	await prisma.sessionKeyProof.deleteMany({
		where: { session: { userId: me.id } },
	});
	expect(codeOf(await rotate(me, set))).toEqual([403, 'K-PR']);

	// The proof removal above is the only change.
	expect({ ...(await snapshot()), proofs: [] }).toEqual({
		...before,
		proofs: [],
	});

	// A sealed key (the proof follows the active key).
	const keyId = await seal(me);
	// Every session (sign-up left one besides the cookie's).
	const sessions = await prisma.session.findMany({
		where: { userId: me.id },
	});
	await prisma.sessionKeyProof.createMany({
		data: sessions.map((s) => ({
			sessionId: s.id,
			verifiedAt: new Date(),
			keyId: 2,
		})),
	});
	expect(codeOf(await rotate(me, { ...set, keyId: keyId + 2 }))).toEqual([
		409,
		'K-SEAL',
	]);
	expect(await audits('user.key.rotate')).toHaveLength(0);
});

test('rotate deletes every key proof of the account, the own one too, and every open challenge, and marks own private vaults keyStale without exposedAt; only the new key proves again', async () => {
	const me = await user('me');
	// A real old key, so that it can try to prove after the switch.
	const oldKey = proofUser();
	await prisma.userKeys.update({
		where: { userId: me.id },
		data: { publicKey: oldKey.userPublic },
	});
	expect((await prove(me, oldKey)).statusCode).toBe(204);
	const other = await user('other');
	const vaultId = await privateVault(me);
	const foreignVault = await privateVault(other);
	const device = await secondSession(me);
	// An open challenge of the other device.
	expect(
		(await api('POST', '/api/v1/keys/me/proof/challenge', device))
			.statusCode
	).toBe(201);
	expect((await envelopes(device)).statusCode).toBe(200);

	expect((await rotate(me, await fullSet(me))).statusCode).toBe(204);

	// Every session must prove the new key: tabs sharing the own session
	// may still hold the old one.
	expect(codeOf(await envelopes(me))).toEqual([403, 'K-PR']);
	expect(codeOf(await envelopes(device))).toEqual([403, 'K-PR']);
	expect(
		await prisma.sessionKeyProof.count({
			where: { session: { userId: me.id } },
		})
	).toBe(0);
	expect(
		await prisma.keyChallenge.count({
			where: {
				sessionId: {
					in: (
						await prisma.session.findMany({
							where: { userId: me.id },
						})
					).map((s) => s.id),
				},
			},
		})
	).toBe(0);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true, exposedAt: null });
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: foreignVault } })
	).toMatchObject({ keyStale: false });
	// The other user's proof stays.
	expect((await envelopes(other)).statusCode).toBe(200);

	// The old key no longer proves; the new one does, for its own session.
	expect(codeOf(await prove(me, oldKey))).toEqual([403, 'K-PF']);
	expect(codeOf(await envelopes(me))).toEqual([403, 'K-PR']);
	expect((await prove(me)).statusCode).toBe(204);
	expect((await envelopes(me)).statusCode).toBe(200);
	expect(
		await prisma.sessionKeyProof.findMany({
			where: { session: { userId: me.id } },
		})
	).toMatchObject([{ keyId: 2 }]);
	expect(codeOf(await envelopes(device))).toEqual([403, 'K-PR']);
});

test('after a key switch, a session that proved the old key creates no vault, membership key or vault rotation grant wrapped to it (K-PR), even past the request check', async () => {
	const me = await user('me');
	const other = await user('other');
	const vaultId = await privateVault(me);
	const orgId = await createOrg(other);
	await setKeys(other, orgId);
	await join(other, orgId, me, 'member');
	const device = await secondSession(me);
	const vault = () => ({
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
	});
	const membership = { publicKey: pub(3), privateWrap: WRAP };
	const vaults = () => prisma.vault.count({ where: { ownerUserId: me.id } });
	const membershipKeys = () =>
		prisma.membershipKey.count({ where: { userId: me.id } });

	expect((await rotate(me, await fullSet(me))).statusCode).toBe(204);

	// The other device: refused at the request check.
	expect(
		codeOf(await api('POST', '/api/v1/vaults', device, vault()))
	).toEqual([403, 'K-PR']);
	expect(
		codeOf(
			await api('PUT', `/api/v1/orgs/${orgId}/membership-key`, device, {
				keyId: 1,
				...membership,
			})
		)
	).toEqual([403, 'K-PR']);
	// A request that passed the check with key 1 just before the switch.
	await expect(createVault(me.id, 1, vault())).rejects.toMatchObject({
		status: 403,
		code: 'K-PR',
	});
	await expect(
		createOwnMembershipKey(me.id, 1, orgId, membership)
	).rejects.toMatchObject({ status: 403, code: 'K-PR' });
	await expect(
		startRotation(me.id, 1, vaultId, {
			fromVersion: 1,
			toVersion: 2,
			name: NEW_SEALED,
			link: NEW_SEALED,
			grants: [],
		})
	).rejects.toMatchObject({ status: 403, code: 'K-PR' });
	expect(await vaults()).toBe(1);
	expect(await membershipKeys()).toBe(0);

	// The same after an approved recovery switched the key (2 → 3).
	await seal(me);
	await expect(createVault(me.id, 2, vault())).rejects.toMatchObject({
		status: 403,
		code: 'K-PR',
	});
	await expect(
		createOwnMembershipKey(me.id, 2, orgId, membership)
	).rejects.toMatchObject({ status: 403, code: 'K-PR' });
	expect(await vaults()).toBe(1);
	expect(await membershipKeys()).toBe(0);

	// With the active key both go through.
	await createVault(me.id, 3, vault());
	await createOwnMembershipKey(me.id, 3, orgId, membership);
	expect(await vaults()).toBe(2);
	expect(await membershipKeys()).toBe(1);
});

test('a private vault marked keyStale by rotate rotates start → items → complete by its owner only; the old grant goes and keyStale clears', async () => {
	const me = await user('me');
	const other = await user('other');
	const vaultId = await privateVault(me);
	const itemId = await item(me, vaultId);
	expect((await rotate(me, await fullSet(me))).statusCode).toBe(204);
	expect((await prove(me)).statusCode).toBe(204);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true });

	// Another user does not see it.
	expect(codeOf(await rotation(other, vaultId))).toEqual([404, 'VA-NF']);
	expect(
		codeOf(
			await api('POST', `/api/v1/vaults/${vaultId}/rotation`, other, {
				fromVersion: 1,
				toVersion: 2,
				name: NEW_SEALED,
				link: NEW_SEALED,
				grants: [],
			})
		)
	).toEqual([404, 'VA-NF']);

	// The recipients: exactly the owner's account key.
	expect(await startVaultRotation(me, vaultId)).toEqual([
		{
			granteeType: 'user',
			granteeId: me.id,
			role: 'manage',
			keyId: 2,
			publicKey: NEXT_PUB,
		},
	]);
	const pending = await api(
		'GET',
		`/api/v1/vaults/${vaultId}/rotation/items`,
		me
	);
	expect(pending.json<{ items: { id: string }[] }>().items).toMatchObject([
		{ id: itemId },
	]);
	const rotated = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/items`,
		me,
		{
			items: [
				{
					id: itemId,
					revision: 1,
					itemKey: NEW_SEALED,
					itemKeyVersion: 2,
					vaultKeyVersion: 2,
					data: NEW_SEALED,
					history: [
						{ revision: 1, data: NEW_SEALED, itemKeyVersion: 2 },
					],
				},
			],
		}
	);
	expect(rotated.json()).toEqual({ conflicts: [], remaining: 0 });
	expect(
		(
			await api(
				'POST',
				`/api/v1/vaults/${vaultId}/rotation/complete`,
				me,
				{
					toVersion: 2,
				}
			)
		).statusCode
	).toBe(204);

	expect(
		await prisma.vaultGrant.findMany({ where: { vaultId } })
	).toMatchObject([
		{
			granteeType: 'user',
			granteeId: me.id,
			keyVersion: 2,
			envelope: NEW_WRAP,
		},
	]);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: false, keyVersion: 2, rotatingTo: null });
	expect(await audits('vault.rotate')).toMatchObject([
		{ orgId: null, actorUserId: me.id },
	]);
});

test('a rotation of a private vault needs its folder tree and the place of its items', async () => {
	const me = await user('me');
	const vaultId = await privateVault(me);
	const itemId = await item(me, vaultId);
	const url = `/api/v1/vaults/${vaultId}`;
	const folders = await api(
		'PUT',
		`${url}/folders`,
		me,
		{ data: SEALED, keyVersion: 1 },
		{ 'if-match': '"0"' }
	);
	expect(folders.statusCode).toBe(200);
	const place = await api('PUT', `/api/v1/items/${itemId}/org-meta`, me, {
		data: SEALED,
		itemKeyVersion: 1,
	});
	expect(place.statusCode).toBe(200);

	const { recipients } = (await rotation(me, vaultId)).json<{
		recipients: Record<string, unknown>[];
	}>();
	const start = (extra: object) =>
		api('POST', `${url}/rotation`, me, {
			fromVersion: 1,
			toVersion: 2,
			name: NEW_SEALED,
			link: NEW_SEALED,
			grants: recipients.map((r) => ({
				...r,
				envelope: NEW_WRAP,
			})),
			...extra,
		});
	expect(codeOf(await start({}))).toEqual([409, 'RO-FOLD']);
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyVersion: 1, rotatingTo: null, folders: SEALED });
	expect(
		(await start({ folders: { data: NEW_SEALED, revision: 1 } })).statusCode
	).toBe(204);

	const pending = await api('GET', `${url}/rotation/items`, me);
	expect(pending.json().items[0].orgMeta).toEqual({
		data: SEALED,
		itemKeyVersion: 1,
		revision: 1,
	});
	const batch = (extra: object) =>
		api('POST', `${url}/rotation/items`, me, {
			items: [
				{
					id: itemId,
					revision: 1,
					itemKey: NEW_SEALED,
					itemKeyVersion: 2,
					vaultKeyVersion: 2,
					data: NEW_SEALED,
					history: [
						{ revision: 1, data: NEW_SEALED, itemKeyVersion: 2 },
					],
					...extra,
				},
			],
		});
	expect((await batch({})).json()).toEqual({
		conflicts: [itemId],
		remaining: 1,
	});
	const orgMeta = { data: NEW_SEALED, itemKeyVersion: 2, revision: 1 };
	expect((await batch({ orgMeta })).json()).toEqual({
		conflicts: [],
		remaining: 0,
	});
	expect(
		await prisma.itemOrgMeta.findUniqueOrThrow({ where: { itemId } })
	).toMatchObject(orgMeta);
});

test('a place written while a rotation batch of a private vault waits is a conflict, never overwritten', async () => {
	const me = await user('me');
	const vaultId = await privateVault(me);
	const itemId = await item(me, vaultId);
	const put = (revision: number, data: string) =>
		api(
			'PUT',
			`/api/v1/items/${itemId}/org-meta`,
			me,
			{ data, itemKeyVersion: 1 },
			revision ? { 'if-match': `"${revision}"` } : {}
		);
	expect((await put(0, SEALED)).statusCode).toBe(200);
	await startVaultRotation(me, vaultId);

	const CHANGED = 'wv1.xc20p.EEEE.FFFF';
	let answers: Promise<{ statusCode: number; json: () => unknown }[]>;
	await prisma.$transaction(
		async (tx) => {
			await tx.$queryRaw`SELECT id FROM Item WHERE id = ${itemId} FOR UPDATE`;
			const written = put(1, CHANGED);
			void written.then(() => undefined);
			await waitForStatement(tx, 'FROM Item WHERE id = % FOR UPDATE');
			const batch = api(
				'POST',
				`/api/v1/vaults/${vaultId}/rotation/items`,
				me,
				{
					items: [
						{
							id: itemId,
							revision: 1,
							itemKey: NEW_SEALED,
							itemKeyVersion: 2,
							vaultKeyVersion: 2,
							data: NEW_SEALED,
							history: [
								{
									revision: 1,
									data: NEW_SEALED,
									itemKeyVersion: 2,
								},
							],
							orgMeta: {
								data: NEW_SEALED,
								itemKeyVersion: 2,
								revision: 1,
							},
						},
					],
				}
			);
			answers = Promise.all([written, batch]);
			// Time for the batch to read what it can and wait for its lock.
			await new Promise((resolve) => setTimeout(resolve, 500));
		},
		{ timeout: 20_000 }
	);
	const [written, batch] = await answers!;
	expect(written.statusCode).toBe(200);
	expect(batch.json()).toEqual({ conflicts: [itemId], remaining: 1 });
	expect(
		await prisma.itemOrgMeta.findUniqueOrThrow({ where: { itemId } })
	).toMatchObject({ data: CHANGED, itemKeyVersion: 1, revision: 2 });
});
