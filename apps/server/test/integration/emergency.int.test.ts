import { beforeEach, expect, test, vi } from 'vitest';

// With SMTP, so that the emergency mails go out (sendMail is mocked).
vi.hoisted(() => {
	process.env.SMTP_HOST = 'smtp.example.com';
	process.env.SMTP_FROM = 'vault@example.com';
});
vi.mock('lib/mailer', async (importOriginal) => ({
	...(await importOriginal<typeof import('lib/mailer')>()),
	sendMail: vi.fn(async () => undefined),
}));

import prisma from '../../src/database';
import { sendMail } from '../../src/lib/mailer';
import { elapse, tick } from '../../src/services/EmergencyService';
import { call } from '../helpers/app';
import { cookies } from '../helpers/authFlow';
import { waitForStatement } from '../helpers/locks';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	createOrg,
	createOrgVault,
	join,
	pub,
	resetDatabase,
	setKeys,
	setMembershipKey,
	uuid7,
} from '../helpers/org';
import { proofUser } from '../helpers/proof';

/// Emergency access (phase 6, task 9): the states, the limits, and that a
/// sealed wrap reaches nobody before the grant and that access really ends
/// on a reject or a revoke (Review Focus 2).

const FROM = 'wv1.x25519a-xc20p.AAAA.BBBB.CCCC';
const DAY = 86_400_000;
const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};
const password = {
	kdfSalt: Buffer.alloc(16, 1).toString('base64'),
	kdfParams: { m: 65536, t: 3, p: 1 },
	envelope: SEALED,
};

type Res = { statusCode: number; json: () => { code?: string } };
const status = (r: Res) => [
	r.statusCode,
	r.statusCode >= 400 ? r.json().code : undefined,
];

type Contact = {
	id: string;
	state: string;
	stale: boolean;
	grantee: { userId: string; key: { keyId: number } | null } | null;
};
type Trusted = {
	id: string;
	state: string;
	owner: { userId: string; key: { keyId: number; publicKey: string } };
	account: { keyId: number; envelope: string } | null;
};

/// Account keys (id 1) with a real key pair: the proof of a takeover.
async function keys(who: Who) {
	const pair = proofUser();
	const created = await api('POST', '/api/v1/keys/me', who, {
		publicKey: pair.userPublic.toString('base64'),
		password,
		recovery: Array.from({ length: 8 }, (_, i) => ({
			...password,
			label: `CODE${i}`,
		})),
	});
	expect(created.statusCode).toBe(201);
	return pair;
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

const attachmentPath = (itemId: string, id: string) =>
	`/api/v1/items/${itemId}/attachments/${id}`;
const upload = (who: Who, itemId: string, id = uuid7()) =>
	api('PUT', attachmentPath(itemId, id), who, Buffer.alloc(100, 1), {
		'content-type': 'application/octet-stream',
		'x-wirevault-attachment-meta': SEALED,
		'x-wirevault-item-key-version': '1',
	});

const emergency = async (who: Who) => {
	const r = await api('GET', '/api/v1/emergency', who);
	expect(r.statusCode).toBe(200);
	return r.json<{ contacts: Contact[]; trusted: Trusted[] }>();
};
const invite = (owner: Who, email: string, kind = 'view', waitDays = 7) =>
	api('POST', '/api/v1/emergency/contacts', owner, { email, kind, waitDays });
const step = (who: Who, id: string, name: string) =>
	api('POST', `/api/v1/emergency/contacts/${id}/${name}`, who);
const revoke = (who: Who, id: string) =>
	api('DELETE', `/api/v1/emergency/contacts/${id}`, who);
const putWraps = (owner: Who, id: string, body: Record<string, unknown>) =>
	api('PUT', `/api/v1/emergency/contacts/${id}/wraps`, owner, {
		granteeKeyId: 1,
		...body,
	});
const viewWraps = (vaultIds: string[]) => ({
	vaults: vaultIds.map((vaultId) => ({
		vaultId,
		keyVersion: 1,
		envelope: FROM,
	})),
});

const mails = () =>
	vi.mocked(sendMail).mock.calls.map(([to, subject]) => `${to}: ${subject}`);

beforeEach(async () => {
	await resetDatabase();
	vi.mocked(sendMail).mockClear();
});

/// An owner with two private vaults (the first with an item and an
/// attachment) and a data vault, a trusted person, both with keys, and a
/// contact of `kind` brought to `until`.
async function setup(
	kind: 'view' | 'takeover',
	until: 'invited' | 'accepted' | 'ready' | 'requested' = 'ready',
	waitDays = 7
) {
	const owner = await account('owner');
	const grantee = await account('trusted');
	const ownerKeys = await keys(owner);
	await keys(grantee);
	// Only the mails of the contact itself.
	vi.mocked(sendMail).mockClear();
	const vaults = [await privateVault(owner), await privateVault(owner)];
	const data = await api('POST', '/api/v1/vaults', owner, {
		id: uuid7(),
		name: SEALED,
		keyVersion: 1,
		grant: { envelope: WRAP },
		data: true,
	});
	expect(data.statusCode).toBe(201);
	const itemId = uuid7();
	expect(
		(
			await api('POST', `/api/v1/vaults/${vaults[0]}/items`, owner, {
				id: itemId,
				...ITEM,
			})
		).statusCode
	).toBe(201);
	const attachmentId = uuid7();
	expect((await upload(owner, itemId, attachmentId)).statusCode).toBe(201);
	const invited = await invite(owner, 'trusted@example.com', kind, waitDays);
	expect(invited.statusCode).toBe(201);
	const id = invited.json<{ id: string }>().id;
	const ctx = { owner, grantee, ownerKeys, vaults, itemId, attachmentId, id };
	if (until === 'invited') return ctx;
	expect((await step(grantee, id, 'accept')).statusCode).toBe(204);
	if (until === 'accepted') return ctx;
	const body =
		kind === 'view' ? viewWraps(vaults) : { account: { envelope: FROM } };
	expect((await putWraps(owner, id, body)).statusCode).toBe(204);
	if (until === 'ready') return ctx;
	expect((await step(grantee, id, 'request')).statusCode).toBe(204);
	return ctx;
}
type Ctx = Awaited<ReturnType<typeof setup>>;

/// What the trusted person reaches of the owner's private vaults: through
/// the sync, the key routes, the item and attachment routes.
async function reach(ctx: Ctx) {
	const { grantee, vaults, itemId, attachmentId } = ctx;
	const sync = await api('GET', '/api/v1/sync', grantee);
	expect(sync.statusCode).toBe(200);
	const body = sync.json<{
		vaults: {
			id: string;
			role: string;
			via: string;
			emergency: { contactId: string; ownerName: string } | null;
		}[];
		items: { id: string }[];
	}>();
	const envelopes = await api('GET', '/api/v1/keys/me/envelopes', grantee);
	expect(envelopes.statusCode).toBe(200);
	// Never: those wraps are the owner's to renew.
	expect(
		envelopes
			.json<{ grants: { vaultId: string }[] }>()
			.grants.filter((g) => vaults.includes(g.vaultId))
	).toEqual([]);
	return {
		vaults: body.vaults
			.filter((v) => vaults.includes(v.id))
			.map((v) => [v.id, v.role, v.via, v.emergency])
			.sort(),
		items: body.items.filter((i) => i.id === itemId).length,
		history: (await api('GET', `/api/v1/items/${itemId}/history`, grantee))
			.statusCode,
		attachment: (
			await api('GET', attachmentPath(itemId, attachmentId), grantee)
		).statusCode,
	};
}
const none = { vaults: [], items: 0, history: 404, attachment: 404 };

/// The owner's own key routes never carry an emergency wrap.
async function ownWraps(owner: Who) {
	const r = await api('GET', '/api/v1/keys/me', owner);
	expect(r.statusCode).toBe(200);
	return r
		.json<{ wraps: { type: string }[] }>()
		.wraps.map((w) => w.type)
		.sort();
}

const contactRows = (id: string) =>
	Promise.all([
		prisma.vaultGrant.findMany({ where: { emergencyContactId: id } }),
		prisma.userKeyWrap.findMany({ where: { emergencyContactId: id } }),
	]);

test('sealed view wraps reach nobody before the grant', async () => {
	const ctx = await setup('view');
	const { owner, grantee, id, vaults } = ctx;
	expect(await reach(ctx)).toEqual(none);
	const [grants] = await contactRows(id);
	expect(grants.map((g) => [g.state, g.role, g.granteeId])).toEqual([
		['sealed', 'read', grantee.id],
		['sealed', 'read', grantee.id],
	]);
	// A rotation of the owner's vault does not wrap to the person.
	const rotation = await api(
		'GET',
		`/api/v1/vaults/${vaults[0]}/rotation`,
		owner
	);
	expect(rotation.statusCode).toBe(200);
	expect(
		rotation.json<{ recipients: { granteeId: string }[] }>().recipients
	).toEqual([expect.objectContaining({ granteeId: owner.id })]);
	// The vault itself stays out of reach for writes too.
	expect(
		status(
			await api('POST', `/api/v1/vaults/${vaults[0]}/items`, grantee, {
				id: uuid7(),
				...ITEM,
			})
		)
	).toEqual([404, 'VA-NF']);
	// No grant list names the person.
	expect(
		status(await api('GET', `/api/v1/vaults/${vaults[0]}/grants`, grantee))
	).toEqual([404, 'VA-NF']);
	expect(
		status(await api('GET', `/api/v1/vaults/${vaults[0]}/grants`, owner))
	).toEqual([400, 'V-IP']);
	// The person's own key rotation neither needs nor gets the sealed grants.
	const rotated = await api('POST', '/api/v1/keys/me/rotate', grantee, {
		keyId: 2,
		publicKey: Buffer.alloc(32, 5).toString('base64'),
		password,
		recovery: Array.from({ length: 8 }, (_, i) => ({
			...password,
			label: `NEW${i}`,
		})),
		dataKeyWrap: 'wv1.xc20p.AAAA.DDDD',
		grants: [],
		membershipKeys: [],
	});
	expect(rotated.statusCode).toBe(204);
	expect((await contactRows(id))[0].map((g) => g.envelope)).toEqual([
		FROM,
		FROM,
	]);
	// The rotation ended the session's proof: prove the new key.
	await prisma.sessionKeyProof.create({
		data: {
			sessionId: (
				await prisma.session.findFirstOrThrow({
					where: { userId: grantee.id },
				})
			).id,
			verifiedAt: new Date(),
			keyId: 2,
		},
	});

	expect((await step(grantee, id, 'request')).statusCode).toBe(204);
	expect(await reach(ctx)).toEqual(none);
	await tick(new Date(Date.now() + 6 * DAY));
	expect(await reach(ctx)).toEqual(none);
	expect((await step(owner, id, 'reject')).statusCode).toBe(204);
	expect(await reach(ctx)).toEqual(none);
	// Long after the wait: a rejected request never opens.
	await tick(new Date(Date.now() + 60 * DAY));
	expect(await reach(ctx)).toEqual(none);
	expect((await emergency(grantee)).trusted[0].state).toBe('rejected');
});

test('a sealed takeover wrap reaches nobody before the grant', async () => {
	const ctx = await setup('takeover', 'requested');
	const { owner, grantee, id } = ctx;
	expect((await emergency(grantee)).trusted[0].account).toBeNull();
	expect(await ownWraps(owner)).toEqual([
		'password',
		...Array(8).fill('recovery_code'),
	]);
	expect(status(await step(grantee, id, 'takeover/challenge'))).toEqual([
		409,
		'EM-STATE',
	]);
	expect(
		status(
			await api(
				'POST',
				`/api/v1/emergency/contacts/${id}/takeover`,
				grantee,
				{
					challengeId: 'x',
					tag: 'x',
					password,
				}
			)
		)
	).toEqual([409, 'EM-STATE']);
	const [, [wrap]] = await contactRows(id);
	expect([wrap.type, wrap.state, wrap.userId]).toEqual([
		'emergency',
		'sealed',
		owner.id,
	]);
});

test('the timer grants after the wait and reminds halfway', async () => {
	const ctx = await setup('view', 'requested', 4);
	const { owner, grantee, id, vaults } = ctx;
	await tick(new Date(Date.now() + DAY));
	expect(mails().filter((m) => m.includes('Reminder'))).toEqual([]);
	await tick(new Date(Date.now() + 2 * DAY + 60_000));
	await tick(new Date(Date.now() + 2 * DAY + 120_000));
	expect(mails().filter((m) => m.includes('Reminder'))).toEqual([
		'owner@example.com: Reminder: emergency access to your account was requested',
	]);
	expect(await reach(ctx)).toEqual(none);
	await tick(new Date(Date.now() + 4 * DAY + 60_000));
	expect((await emergency(owner)).contacts[0].state).toBe('granted');
	expect(await reach(ctx)).toEqual({
		vaults: vaults
			.map((v) => [
				v,
				'read',
				'emergency',
				{ contactId: id, ownerName: 'owner' },
			])
			.sort(),
		items: 1,
		// The current versions only (BAUPLAN: no history).
		history: 404,
		attachment: 200,
	});
	expect(mails()).toContain(
		'trusted@example.com: Emergency access was granted'
	);
	expect(mails()).toContain(
		'owner@example.com: Emergency access was granted'
	);
	const audit = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'emergency.grant' },
	});
	expect([audit.actorUserId, audit.data]).toEqual([null, { early: false }]);
	expect((await emergency(grantee)).trusted[0].state).toBe('granted');
});

test('a granted view reads no history, neither of an item nor of a vault; the owner does', async () => {
	const ctx = await setup('view', 'requested');
	const { owner, grantee, vaults, itemId, id } = ctx;
	expect((await step(owner, id, 'approve')).statusCode).toBe(204);
	const histories = (who: Who) =>
		Promise.all([
			api('GET', `/api/v1/items/${itemId}/history`, who),
			api('GET', `/api/v1/vaults/${vaults[0]}/history`, who),
		]);
	expect((await histories(grantee)).map(status)).toEqual([
		[404, 'IT-NF'],
		[404, 'VA-NF'],
	]);
	expect((await histories(owner)).map((r) => r.statusCode)).toEqual([
		200, 200,
	]);
	// The item itself is there.
	expect((await reach(ctx)).items).toBe(1);
});

test('the owner approves early; the test hook ends the wait', async () => {
	const ctx = await setup('view', 'requested', 30);
	expect(status(await step(ctx.grantee, ctx.id, 'approve'))).toEqual([
		404,
		'EM-NF',
	]);
	expect((await step(ctx.owner, ctx.id, 'approve')).statusCode).toBe(204);
	expect((await reach(ctx)).attachment).toBe(200);
	expect(status(await step(ctx.owner, ctx.id, 'approve'))).toEqual([
		409,
		'EM-STATE',
	]);

	await resetDatabase();
	const other = await setup('takeover', 'requested', 30);
	await expect(elapse(other.owner.id, other.id)).resolves.toBeUndefined();
	expect((await emergency(other.grantee)).trusted[0].account).toEqual({
		keyId: 1,
		envelope: FROM,
	});
	// Still never in the owner's own key routes.
	expect(await ownWraps(other.owner)).not.toContain('emergency');
});

test('granted view reads the private vaults and attachments, writes nothing', async () => {
	const ctx = await setup('view', 'requested');
	const { owner, grantee, id, vaults, itemId, attachmentId } = ctx;
	expect((await step(owner, id, 'approve')).statusCode).toBe(204);
	const sync = await api('GET', '/api/v1/sync', grantee);
	const [vault] = sync
		.json<{ vaults: { id: string; grant: { envelope: string } }[] }>()
		.vaults.filter((v) => v.id === vaults[0]);
	expect(vault.grant.envelope).toBe(FROM);
	// Never the owner's data vault.
	expect(
		sync.json<{ vaults: { data: boolean }[] }>().vaults.some((v) => v.data)
	).toBe(false);
	const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
	for (const [method, url, body, headers] of [
		[
			'PUT',
			`/api/v1/items/${itemId}`,
			ITEM,
			{ 'if-match': `"${item.revision}"` },
		],
		['POST', `/api/v1/vaults/${vaults[0]}/items`, { id: uuid7(), ...ITEM }],
		['DELETE', attachmentPath(itemId, attachmentId)],
		[
			'DELETE',
			`/api/v1/vaults/${vaults[1]}`,
			undefined,
			{ 'if-match': '"1"' },
		],
		[
			'PATCH',
			`/api/v1/vaults/${vaults[1]}`,
			{ name: SEALED },
			{ 'if-match': '"1"' },
		],
	] as const) {
		const r = await api(method, url, grantee, body, headers ?? {});
		expect([url, r.statusCode]).toEqual([url, 403]);
	}
	expect((await upload(grantee, itemId)).statusCode).toBe(403);
	// A vault rotation is the owner's: the person never starts one.
	expect(
		(await api('GET', `/api/v1/vaults/${vaults[0]}/rotation`, grantee))
			.statusCode
	).toBe(403);
	expect(await prisma.item.count({ where: { vaultId: vaults[0] } })).toBe(1);
});

test('a revoke in any state ends access and deletes the wraps', async () => {
	for (const at of [
		'invited',
		'accepted',
		'ready',
		'requested',
		'rejected',
		'granted',
	] as const) {
		await resetDatabase();
		const ctx = await setup(
			'view',
			at === 'invited' || at === 'accepted' || at === 'ready'
				? at
				: 'requested'
		);
		if (at === 'rejected') await step(ctx.owner, ctx.id, 'reject');
		if (at === 'granted') await step(ctx.owner, ctx.id, 'approve');
		vi.mocked(sendMail).mockClear();
		expect([at, (await revoke(ctx.owner, ctx.id)).statusCode]).toEqual([
			at,
			204,
		]);
		expect(await contactRows(ctx.id)).toEqual([[], []]);
		expect(await reach(ctx)).toEqual(none);
		expect((await emergency(ctx.owner)).contacts[0].state).toBe('revoked');
		expect(status(await revoke(ctx.owner, ctx.id))).toEqual([
			409,
			'EM-STATE',
		]);
		expect(status(await step(ctx.grantee, ctx.id, 'request'))).toEqual(
			at === 'invited' ? [404, 'EM-NF'] : [409, 'EM-STATE']
		);
		// The person had the vault keys only once granted.
		const stale = await prisma.vault.findMany({
			where: { id: { in: ctx.vaults } },
		});
		expect(stale.map((v) => v.keyStale)).toEqual(
			at === 'granted' ? [true, true] : [false, false]
		);
		expect(mails()).toEqual([
			'trusted@example.com: Emergency access ended',
		]);
	}
});

test('the person declines or leaves; strangers cannot', async () => {
	const ctx = await setup('takeover', 'invited');
	const stranger = await account('stranger');
	for (const name of ['accept', 'request', 'reject', 'approve']) {
		expect(status(await step(stranger, ctx.id, name))).toEqual([
			404,
			'EM-NF',
		]);
	}
	expect(status(await revoke(stranger, ctx.id))).toEqual([404, 'EM-NF']);
	expect((await emergency(stranger)).trusted).toEqual([]);
	// The invited address declines.
	expect((await revoke(ctx.grantee, ctx.id)).statusCode).toBe(204);
	// The person hears, also when they decline themselves.
	expect(mails().at(-1)).toBe('trusted@example.com: Emergency access ended');

	// Granted takeover, then the person leaves: the wrap goes.
	const again = await invite(ctx.owner, 'trusted@example.com', 'takeover');
	expect(again.statusCode).toBe(201);
	const id = again.json<{ id: string }>().id;
	// The revoked contact of the same address is gone.
	expect((await emergency(ctx.owner)).contacts.map((c) => c.id)).toEqual([
		id,
	]);
	await step(ctx.grantee, id, 'accept');
	await putWraps(ctx.owner, id, { account: { envelope: FROM } });
	await step(ctx.grantee, id, 'request');
	await step(ctx.owner, id, 'approve');
	expect((await emergency(ctx.grantee)).trusted[0].account).not.toBeNull();
	expect((await revoke(ctx.grantee, id)).statusCode).toBe(204);
	expect(await contactRows(id)).toEqual([[], []]);
	expect((await emergency(ctx.grantee)).trusted[0]).toMatchObject({
		state: 'revoked',
		account: null,
	});
});

test('takeover sets a new master password like an account recovery', async () => {
	const ctx = await setup('takeover', 'requested');
	const { owner, grantee, id, ownerKeys } = ctx;
	await step(owner, id, 'approve');
	const challenge = async () => {
		const r = await step(grantee, id, 'takeover/challenge');
		expect(r.statusCode).toBe(201);
		return r.json<{ id: string; serverPublicKey: string; nonce: string }>();
	};
	const take = (body: Record<string, unknown>) =>
		api('POST', `/api/v1/emergency/contacts/${id}/takeover`, grantee, body);

	// The person's own proof route does not take the owner's challenge.
	const foreign = await challenge();
	expect(
		status(
			await api('POST', '/api/v1/keys/me/proof', grantee, {
				id: foreign.id,
				tag: ownerKeys.userTag(foreign.serverPublicKey, foreign.nonce),
			})
		)
	).toEqual([403, 'K-PF']);
	// A wrong tag (the person's own key would not do either).
	const wrong = await challenge();
	expect(
		status(
			await take({
				challengeId: wrong.id,
				tag: Buffer.alloc(32).toString('base64'),
				password,
			})
		)
	).toEqual([403, 'K-PF']);
	// Only with a fresh sign-in.
	await prisma.session.updateMany({
		where: { userId: grantee.id },
		data: { createdAt: new Date(Date.now() - 11 * 60_000) },
	});
	const old = await challenge();
	expect(
		status(
			await take({
				challengeId: old.id,
				tag: ownerKeys.userTag(old.serverPublicKey, old.nonce),
				password,
			})
		)
	).toEqual([403, 'A-RA']);
	await prisma.session.updateMany({
		where: { userId: grantee.id },
		data: { createdAt: new Date() },
	});

	vi.mocked(sendMail).mockClear();
	const good = await challenge();
	const newPassword = { ...password, envelope: 'wv1.xc20p.NEW.PASSWORD' };
	expect(
		(
			await take({
				challengeId: good.id,
				tag: ownerKeys.userTag(good.serverPublicKey, good.nonce),
				password: newPassword,
			})
		).statusCode
	).toBe(204);
	const wraps = await prisma.userKeyWrap.findMany({
		where: { userId: owner.id },
	});
	expect(wraps.map((w) => [w.type, w.envelope, w.keyId])).toEqual([
		['password', newPassword.envelope, 1],
	]);
	expect(await prisma.session.count({ where: { userId: owner.id } })).toBe(0);
	// The person's own session stays.
	expect(await prisma.session.count({ where: { userId: grantee.id } })).toBe(
		1
	);
	expect(await contactRows(id)).toEqual([[], []]);
	expect(
		(await prisma.emergencyContact.findUniqueOrThrow({ where: { id } }))
			.state
	).toBe('revoked');
	expect(mails().sort()).toEqual([
		'owner@example.com: A new master password was set through emergency access',
		'trusted@example.com: A new master password was set through emergency access',
	]);
	const audit = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'emergency.takeover' },
	});
	expect([audit.actorUserId, audit.targetId]).toEqual([grantee.id, owner.id]);
	// Used up.
	expect(status(await step(grantee, id, 'takeover/challenge'))).toEqual([
		409,
		'EM-STATE',
	]);
});

/// A granted takeover of `ctx`, through a real proof of the owner's key.
async function takeOver(ctx: Ctx) {
	const challenge = await step(ctx.grantee, ctx.id, 'takeover/challenge');
	expect(challenge.statusCode).toBe(201);
	const c = challenge.json<{
		id: string;
		serverPublicKey: string;
		nonce: string;
	}>();
	return api(
		'POST',
		`/api/v1/emergency/contacts/${ctx.id}/takeover`,
		ctx.grantee,
		{
			challengeId: c.id,
			tag: ctx.ownerKeys.userTag(c.serverPublicKey, c.nonce),
			password,
		}
	);
}

test('takeover leaves org data to the orgs and ends every other contact', async () => {
	const ctx = await setup('takeover', 'requested');
	const { owner, id } = ctx;
	// An org with recovery on, the owner a member with an org vault.
	const boss = await account('boss');
	const orgId = await createOrg(boss);
	await setKeys(boss, orgId);
	expect(
		(
			await api('PATCH', `/api/v1/orgs/${orgId}/policy`, boss, {
				recoveryEnabled: true,
			})
		).statusCode
	).toBe(204);
	await join(boss, orgId, owner, 'member');
	await setMembershipKey(owner, orgId, pub(4));
	expect(
		(
			await api(
				'PUT',
				`/api/v1/orgs/${orgId}/membership-key/recovery`,
				owner,
				{ orgKeyId: 1, envelope: 'wv1.x25519-xc20p.AAAA.BBBB.EEEE' }
			)
		).statusCode
	).toBe(204);
	const orgVault = await createOrgVault(owner, orgId);
	expect(orgVault.statusCode).toBe(201);
	// A second person with granted view.
	const other = await account('other');
	await keys(other);
	const second = (await invite(owner, 'other@example.com')).json<{
		id: string;
	}>().id;
	await step(other, second, 'accept');
	await putWraps(owner, second, viewWraps(ctx.vaults));
	await step(other, second, 'request');
	await step(owner, second, 'approve');
	await step(owner, id, 'approve');
	const before = await api('GET', '/api/v1/keys/me/envelopes', owner);
	expect(
		before.json<{ membershipKeys: unknown[] }>().membershipKeys
	).toHaveLength(1);

	vi.mocked(sendMail).mockClear();
	expect((await takeOver(ctx)).statusCode).toBe(204);
	// Every other contact ended with its wraps.
	const rows = await prisma.emergencyContact.findMany({
		where: { ownerId: owner.id },
	});
	expect(rows.map((r) => r.state)).toEqual(['revoked', 'revoked']);
	expect(await contactRows(second)).toEqual([[], []]);
	expect(await reach({ ...ctx, grantee: other, id: second })).toEqual(none);
	expect(mails().sort()).toEqual([
		'other@example.com: Emergency access ended',
		'owner@example.com: A new master password was set through emergency access',
		'trusted@example.com: A new master password was set through emergency access',
	]);

	// The new master password opens no membership key: sign in again.
	const signedIn = await call('POST', '/api/auth/sign-in/email', {
		remoteAddress: '10.99.0.1',
		payload: { email: 'owner@example.com', password: 'correct horse' },
	});
	expect(signedIn.statusCode).toBe(200);
	const again: Who = { ...owner, cookie: cookies(signedIn) };
	const session = await prisma.session.findFirstOrThrow({
		where: { userId: owner.id },
	});
	await prisma.sessionKeyProof.create({
		data: { sessionId: session.id, verifiedAt: new Date(), keyId: 1 },
	});
	const envelopes = await api('GET', '/api/v1/keys/me/envelopes', again);
	expect(
		envelopes.json<{ membershipKeys: unknown[] }>().membershipKeys
	).toEqual([]);
	const sync = (await api('GET', '/api/v1/sync', again)).json<{
		orgs: { membership: { key: { privateWrap: string } } }[];
		vaults: { id: string; via: string }[];
	}>();
	expect(sync.orgs.map((o) => o.membership.key.privateWrap)).toEqual(['']);
	// The org vault's key stays wrapped to the membership key only.
	expect(sync.vaults.filter((v) => v.via !== 'user')).toEqual([
		expect.objectContaining({ via: 'member' }),
	]);

	// The org recovers the membership (2c) to the unchanged account key.
	const asked = await api(
		'POST',
		`/api/v1/orgs/${orgId}/recovery-requests`,
		again,
		{ userKeyId: 1 }
	);
	expect(asked.statusCode).toBe(201);
	expect(
		(
			await api(
				'POST',
				`/api/v1/recovery-requests/${asked.json<{ id: string }>().id}/approve`,
				boss,
				{ privateWrap: WRAP }
			)
		).statusCode
	).toBe(204);
	const after = await api('GET', '/api/v1/keys/me/envelopes', again);
	expect(
		after
			.json<{ membershipKeys: { privateWrap: string }[] }>()
			.membershipKeys.map((m) => m.privateWrap)
	).toEqual([WRAP]);
});

test("takeover drops the item grants others gave the owner, never the owner's own", async () => {
	const ctx = await setup('takeover', 'requested');
	const sharer = await account('sharer');
	await keys(sharer);
	const theirVault = await privateVault(sharer);
	const theirItem = uuid7();
	expect(
		(
			await api('POST', `/api/v1/vaults/${theirVault}/items`, sharer, {
				id: theirItem,
				...ITEM,
			})
		).statusCode
	).toBe(201);
	const grant = (itemId: string, granteeId: string, createdBy: string) =>
		prisma.itemGrant.create({
			data: {
				itemId,
				granteeType: 'user',
				granteeId,
				granteeKeyId: 1,
				role: 'read',
				keyVersion: 1,
				envelope: FROM,
				senderType: 'user',
				senderKeyId: 1,
				createdBy,
			},
		});
	await grant(theirItem, ctx.owner.id, sharer.id);
	await grant(ctx.itemId, sharer.id, ctx.owner.id);
	await step(ctx.owner, ctx.id, 'approve');

	expect((await takeOver(ctx)).statusCode).toBe(204);
	expect(
		await prisma.itemGrant.findMany({
			select: { itemId: true, granteeId: true },
		})
	).toEqual([{ itemId: ctx.itemId, granteeId: sharer.id }]);
	// The sharer's client gives the item a new key.
	const stale = async (id: string) =>
		(await prisma.item.findUniqueOrThrow({ where: { id } })).keyStale;
	expect(await stale(theirItem)).toBe(true);
	expect(await stale(ctx.itemId)).toBe(false);
});

/// Runs `meanwhile` while the owner's account key row is locked: a takeover
/// started first waits on that lock, so what `meanwhile` commits lands
/// between the takeover's pre-check and its transaction.
async function whileKeyLocked(
	ownerId: string,
	takeover: () => Promise<{ statusCode: number }>,
	meanwhile: () => Promise<unknown>
) {
	let taken: Promise<{ statusCode: number }> | undefined;
	await prisma.$transaction(
		async (tx) => {
			await tx.$queryRaw`SELECT keyId FROM UserKeys WHERE userId = ${ownerId} FOR UPDATE`;
			taken = takeover();
			await waitForStatement(
				tx,
				'FROM UserKeys WHERE userId = % FOR UPDATE'
			);
			await meanwhile();
		},
		{ timeout: 20_000 }
	);
	return taken!;
}

test('a revoke committed before the takeover transaction wins', async () => {
	const ctx = await setup('takeover', 'requested');
	const { owner, id } = ctx;
	await step(owner, id, 'approve');
	const taken = await whileKeyLocked(
		owner.id,
		() => takeOver(ctx),
		async () => expect((await revoke(owner, id)).statusCode).toBe(204)
	);
	expect(status(taken as Res)).toEqual([409, 'EM-STATE']);
	// Nothing was taken over: the owner keeps the wraps and the session.
	expect(await ownWraps(owner)).toEqual([
		'password',
		...Array(8).fill('recovery_code'),
	]);
	expect(
		await prisma.userKeyWrap.count({
			where: { userId: owner.id, envelope: password.envelope },
		})
	).toBe(9);
	expect(await prisma.session.count({ where: { userId: owner.id } })).toBe(1);
	expect(
		await prisma.auditEvent.count({
			where: { action: 'emergency.takeover' },
		})
	).toBe(0);
});

test('a contact granted during the takeover ends with its vaults exposed', async () => {
	const ctx = await setup('takeover', 'requested');
	const { owner, id, vaults } = ctx;
	const other = await account('other');
	await keys(other);
	const second = (await invite(owner, 'other@example.com')).json<{
		id: string;
	}>().id;
	await step(other, second, 'accept');
	await putWraps(owner, second, viewWraps(vaults));
	await step(other, second, 'request');
	await step(owner, id, 'approve');
	const taken = await whileKeyLocked(
		owner.id,
		() => takeOver(ctx),
		async () =>
			expect((await step(owner, second, 'approve')).statusCode).toBe(204)
	);
	expect(taken.statusCode).toBe(204);
	expect(
		(
			await prisma.emergencyContact.findUniqueOrThrow({
				where: { id: second },
			})
		).state
	).toBe('revoked');
	expect(await contactRows(second)).toEqual([[], []]);
	// The person may have read the vaults: they need a new key.
	const stale = await prisma.vault.findMany({
		where: { id: { in: vaults } },
	});
	expect(stale.map((v) => v.keyStale)).toEqual([true, true]);
	const audit = await prisma.auditEvent.findFirstOrThrow({
		where: { action: 'emergency.revoke', targetId: second },
	});
	expect(audit.data).toEqual({ by: 'takeover', state: 'granted' });
});

test('limits and checks of invitations and uploads', async () => {
	const ctx = await setup('view', 'accepted');
	const { owner, grantee, id, vaults } = ctx;
	// The invitation route allows 10 calls a minute: bad bodies from another.
	const other = await account('other');
	for (const waitDays of [0, 31, 1.5]) {
		expect(
			status(await invite(other, 'x@example.com', 'view', waitDays))
		).toEqual([400, 'V-IP']);
	}
	expect(status(await invite(other, 'x@example.com', 'admin'))).toEqual([
		400,
		'V-IP',
	]);
	expect(status(await invite(owner, 'Owner@Example.com'))).toEqual([
		403,
		'EM-SELF',
	]);
	expect(status(await invite(owner, 'TRUSTED@example.com'))).toEqual([
		409,
		'EM-EX',
	]);
	for (let i = 0; i < 4; i++) {
		expect((await invite(owner, `p${i}@example.com`)).statusCode).toBe(201);
	}
	expect(status(await invite(owner, 'p9@example.com'))).toEqual([
		409,
		'EM-LIM',
	]);

	// The set of private vaults, exactly, at their key versions.
	expect(status(await putWraps(owner, id, viewWraps([vaults[0]])))).toEqual([
		409,
		'K-SET',
	]);
	const data = await prisma.vault.findFirstOrThrow({
		where: { dataFor: owner.id },
	});
	expect(
		status(await putWraps(owner, id, viewWraps([...vaults, data.id])))
	).toEqual([409, 'K-SET']);
	expect(
		status(
			await putWraps(owner, id, {
				vaults: vaults.map((vaultId) => ({
					vaultId,
					keyVersion: 2,
					envelope: FROM,
				})),
			})
		)
	).toEqual([409, 'K-SET']);
	expect(
		status(
			await putWraps(owner, id, { ...viewWraps(vaults), granteeKeyId: 2 })
		)
	).toEqual([409, 'K-VER']);
	expect(
		status(await putWraps(owner, id, { account: { envelope: FROM } }))
	).toEqual([400, 'V-IP']);
	// Only from the owner, and with a wrap from a sender.
	expect(status(await putWraps(grantee, id, viewWraps(vaults)))).toEqual([
		404,
		'EM-NF',
	]);
	expect(
		status(
			await putWraps(owner, id, {
				vaults: vaults.map((vaultId) => ({
					vaultId,
					keyVersion: 1,
					envelope: WRAP,
				})),
			})
		)
	).toEqual([400, 'V-IP']);
	// Asking before the wraps are there.
	expect(status(await step(grantee, id, 'request'))).toEqual([
		409,
		'EM-STATE',
	]);
	expect(await contactRows(id)).toEqual([[], []]);
});

test('the invited address decides; the owner learns no account', async () => {
	const owner = await account('owner');
	await keys(owner);
	const known = await invite(owner, 'trusted@example.com');
	const unknown = await invite(owner, 'nobody@example.com');
	const shape = (r: { json: () => Record<string, unknown> }) =>
		Object.entries(r.json())
			.filter(([k]) => !['id', 'createdAt', 'email'].includes(k))
			.sort();
	expect(shape(known)).toEqual(shape(unknown));
	expect(known.json<Contact>().grantee).toBeNull();

	const grantee = await account('trusted');
	const other = await account('other');
	await keys(other);
	const id = known.json<{ id: string }>().id;
	expect((await emergency(grantee)).trusted.map((t) => t.id)).toEqual([id]);
	expect((await emergency(other)).trusted).toEqual([]);
	expect(status(await step(other, id, 'accept'))).toEqual([404, 'EM-NF']);
	// Without account keys there is nothing to wrap to.
	expect(status(await step(grantee, id, 'accept'))).toEqual([404, 'K-NF']);
	await keys(grantee);
	expect((await step(grantee, id, 'accept')).statusCode).toBe(204);
	expect(status(await step(grantee, id, 'accept'))).toEqual([
		409,
		'EM-STATE',
	]);
	const [contact] = (await emergency(owner)).contacts;
	expect(contact).toMatchObject({
		state: 'accepted',
		grantee: { userId: grantee.id, key: { keyId: 1 } },
		stale: false,
	});
});

test('wraps go stale on vault or key changes and are renewed', async () => {
	const ctx = await setup('view');
	const { owner, id, vaults } = ctx;
	expect((await emergency(owner)).contacts[0].stale).toBe(false);
	const third = await privateVault(owner);
	expect((await emergency(owner)).contacts[0].stale).toBe(true);
	expect(
		(await putWraps(owner, id, viewWraps([...vaults, third]))).statusCode
	).toBe(204);
	expect((await emergency(owner)).contacts[0]).toMatchObject({
		state: 'ready',
		stale: false,
	});
	// A key switch of the person.
	await prisma.userKeys.update({
		where: { userId: ctx.grantee.id },
		data: { keyId: 2 },
	});
	expect((await emergency(owner)).contacts[0].stale).toBe(true);

	// A rotation of the owner's account key drops the takeover wrap.
	await resetDatabase();
	const t = await setup('takeover');
	expect((await emergency(t.owner)).contacts[0].stale).toBe(false);
	await prisma.userKeyWrap.deleteMany({
		where: { emergencyContactId: t.id },
	});
	expect((await emergency(t.owner)).contacts[0].stale).toBe(true);
});

test('every step mails the side that acts or is told', async () => {
	const ctx = await setup('view', 'requested', 2);
	await step(ctx.owner, ctx.id, 'reject');
	const [, , html] = vi.mocked(sendMail).mock.calls[3];
	expect(html).toContain('https://vault.example.com/emergency');
	expect(html).toContain('trusted asks for emergency access');
	await step(ctx.grantee, ctx.id, 'request');
	await tick(new Date(Date.now() + DAY + 60_000));
	await tick(new Date(Date.now() + 2 * DAY + 60_000));
	await revoke(ctx.owner, ctx.id);
	expect(mails()).toEqual([
		'trusted@example.com: You are asked to be an emergency contact',
		'owner@example.com: Your emergency contact accepted',
		'trusted@example.com: Emergency access is set up',
		'owner@example.com: Urgent: emergency access to your account was requested',
		'trusted@example.com: Your request for emergency access was rejected',
		'owner@example.com: Urgent: emergency access to your account was requested',
		'owner@example.com: Reminder: emergency access to your account was requested',
		'trusted@example.com: Emergency access was granted',
		'owner@example.com: Emergency access was granted',
		'trusted@example.com: Emergency access ended',
	]);
	const audit = await prisma.auditEvent.findMany({
		where: { targetId: ctx.id },
		orderBy: { createdAt: 'asc' },
	});
	expect(audit.map((a) => a.action)).toEqual([
		'emergency.invite',
		'emergency.accept',
		'emergency.ready',
		'emergency.request',
		'emergency.reject',
		'emergency.request',
		'emergency.grant',
		'emergency.revoke',
	]);
});

test('at most 10 invitations a day per owner', async () => {
	const owner = await account('owner');
	await keys(owner);
	const at = new Date();
	await prisma.auditEvent.createMany({
		data: Array.from({ length: 10 }, () => ({
			actorUserId: owner.id,
			action: 'emergency.invite',
			createdAt: at,
		})),
	});
	expect(status(await invite(owner, 'a@example.com'))).toEqual([429, 'RL']);
	await prisma.auditEvent.updateMany({
		where: { actorUserId: owner.id },
		data: { createdAt: new Date(Date.now() - DAY - 60_000) },
	});
	expect((await invite(owner, 'a@example.com')).statusCode).toBe(201);
});

test('the test route to end a wait is absent by default', async () => {
	const ctx = await setup('view', 'requested');
	expect(
		status(
			await api(
				'POST',
				`/api/v1/test/emergency/${ctx.id}/elapse`,
				ctx.owner
			)
		)
	).toEqual([404, 'NF']);
	expect((await emergency(ctx.owner)).contacts[0].state).toBe('requested');
});

test("the owner pins the person's key; only the owner sets or sees the pin", async () => {
	const ctx = await setup('view', 'invited');
	const pin = (who: Who, value = SEALED) =>
		api('PUT', `/api/v1/emergency/contacts/${ctx.id}/pin`, who, {
			pin: value,
		});
	// Nobody to pin before the acceptance.
	expect(status(await pin(ctx.owner))).toEqual([409, 'EM-STATE']);
	await step(ctx.grantee, ctx.id, 'accept');
	// The person and strangers cannot.
	expect(status(await pin(ctx.grantee))).toEqual([404, 'EM-NF']);
	expect(status(await pin(await account('stranger')))).toEqual([
		404,
		'EM-NF',
	]);
	// Only a sealed envelope.
	expect(status(await pin(ctx.owner, 'plain'))).toEqual([400, 'V-IP']);
	expect((await pin(ctx.owner)).statusCode).toBe(204);
	const [own] = (await emergency(ctx.owner)).contacts as (Contact & {
		ownerPin: string | null;
	})[];
	expect(own.ownerPin).toBe(SEALED);
	// Never in the person's view.
	const [theirs] = (await emergency(ctx.grantee)).trusted;
	expect(theirs).not.toHaveProperty('ownerPin');
	expect(JSON.stringify(theirs)).not.toContain(SEALED);
	expect(
		(
			await prisma.auditEvent.findMany({
				where: { action: 'emergency.pin', targetId: ctx.id },
			})
		).map((e) => e.data)
	).toHaveLength(1);
	// Not once revoked.
	await revoke(ctx.owner, ctx.id);
	expect(status(await pin(ctx.owner))).toEqual([409, 'EM-STATE']);
});
