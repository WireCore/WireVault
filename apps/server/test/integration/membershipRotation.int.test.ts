import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import {
	initSync,
	newKeyPair,
	newSymmetricKey,
	publicKeyOf,
	unwrapMembershipRecovery,
	unwrapOrgKey,
	unwrapTeamKey,
	unwrapVaultKey,
	wrapMembershipRecovery,
	wrapOrgKey,
	wrapTeamKey,
	wrapVaultKey,
} from '@wirevault/core-wasm';
import prisma from '../../src/database';
import {
	SEALED,
	WRAP,
	type Who,
	account,
	api,
	createOrg,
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

/// Rotation of a stale membership key (phase 2c, task 5): every envelope
/// wrapped to it is replaced in one transaction, with a new recovery wrap.

type Envelopes = {
	vaultGrants: { vaultId: string; keyVersion: number; envelope: string }[];
	teamKeyGrants: { teamId: string; keyId: number; envelope: string }[];
	orgKeyGrants: { keyId: number; envelope: string }[];
};

/// Envelopes of the new membership key, told apart from `WRAP`.
const NEW = 'wv1.x25519-xc20p.AAAA.BBBB.FFFF';
const RECOVERY = 'wv1.x25519-xc20p.AAAA.BBBB.EEEE';

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const codeOf = (r: { statusCode: number; json: () => { code?: string } }) => [
	r.statusCode,
	r.json().code,
];

async function envelopesOf(who: Who, orgId: string) {
	const response = await api(
		'GET',
		`/api/v1/orgs/${orgId}/membership-key/envelopes`,
		who
	);
	expect(response.statusCode).toBe(200);
	return response.json<Envelopes>();
}

const rotate = (who: Who, orgId: string, body: Record<string, unknown>) =>
	api('POST', `/api/v1/orgs/${orgId}/membership-key/rotate`, who, body);

/// A rotation body re-wrapping every envelope of `envs` (placeholders).
const bodyFor = (envs: Envelopes, over: Record<string, unknown> = {}) => ({
	keyId: 2,
	publicKey: pub(20),
	privateWrap: NEW,
	recovery: { orgKeyId: 2, envelope: RECOVERY },
	vaultGrants: envs.vaultGrants.map((g) => ({ ...g, envelope: NEW })),
	teamKeyGrants: envs.teamKeyGrants.map((g) => ({ ...g, envelope: NEW })),
	orgKeyGrants: envs.orgKeyGrants.map((g) => ({ ...g, envelope: NEW })),
	...over,
});

const keyOf = (id: string) =>
	prisma.membershipKey.findUniqueOrThrow({ where: { memberId: id } });

/// An organisation with recovery on and real keys: the owner, `ada` (an
/// admin with membership key `m1`, a vault and a team of her own, the org
/// key and a recovery wrap to org key `o1`) and `bob`, a second admin with
/// the org key.
async function setup() {
	const o1 = newKeyPair();
	const m1 = newKeyPair();
	const owner = await account('owner');
	const ada = await account('ada');
	const bob = await account('bob');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId, {
		orgPublicKey: b64(o1.publicKey),
		membershipPublicKey: pub(1),
	});
	const ownerId = await memberId(orgId, owner);
	const adaId = await join(owner, orgId, ada, 'admin');
	await setMembershipKey(ada, orgId, b64(m1.publicKey));
	const bobId = await join(owner, orgId, bob, 'admin');
	await setMembershipKey(bob, orgId, pub(3));
	await grantOrgKeys(owner);
	const on = await api('PATCH', `/api/v1/orgs/${orgId}/policy`, owner, {
		recoveryEnabled: true,
	});
	expect(on.statusCode).toBe(204);

	const vaultKey = newSymmetricKey();
	const vaultId = uuid7();
	const vault = await api('POST', '/api/v1/vaults', ada, {
		id: vaultId,
		name: SEALED,
		keyVersion: 1,
		orgId,
		grant: { envelope: wrapVaultKey(vaultKey, m1.publicKey, vaultId, 1) },
		orgGrant: { envelope: WRAP, orgKeyId: 1 },
	});
	expect(vault.statusCode).toBe(201);

	const teamKey = newKeyPair();
	const teamId = uuid7();
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, ada, {
		id: teamId,
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: b64(teamKey.publicKey),
			grants: [
				{
					granteeType: 'member',
					granteeId: adaId,
					envelope: wrapTeamKey(
						teamKey.handle,
						m1.publicKey,
						teamId,
						1,
						'member',
						adaId
					),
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
	expect(team.statusCode).toBe(201);

	const recovery = wrapMembershipRecovery(
		m1.handle,
		o1.publicKey,
		orgId,
		1,
		adaId,
		1
	);
	const wrapped = await api(
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key/recovery`,
		ada,
		{ orgKeyId: 1, envelope: recovery }
	);
	expect(wrapped.statusCode).toBe(204);
	return {
		owner,
		ada,
		orgId,
		ownerId,
		adaId,
		bobId,
		o1,
		m1,
		vaultId,
		teamId,
		recovery,
	};
}

/// Bob leaves with the org key: the org key and ada's key become stale.
async function loseHolder(ctx: Awaited<ReturnType<typeof setup>>) {
	const { owner, orgId, adaId, bobId } = ctx;
	expect((await removeMember(owner, orgId, bobId)).statusCode).toBe(200);
	expect((await keyOf(adaId)).stale).toBe(true);
}

/// The owner rotates the org key to `o2`, wrapped to the owner and the
/// `more` grants; the team keys move along with `teamOrgGrants`.
async function rekey(
	ctx: Awaited<ReturnType<typeof setup>>,
	more: { memberId: string; envelope: string }[] = [],
	teamOrgGrants: { teamId: string; envelope: string }[] = [],
	o2 = newKeyPair()
) {
	const { owner, orgId, ownerId } = ctx;
	const info = await api('GET', `/api/v1/orgs/${orgId}/keys/rekey`, owner);
	const { vaults, recipients } = info.json<{
		vaults: { id: string; keyVersion: number }[];
		recipients: { memberId: string; keyId: number }[];
	}>();
	// Each grant names the membership key it is wrapped to.
	const keyIdOf = (memberId: string) =>
		recipients.find((r) => r.memberId === memberId)?.keyId ?? 1;
	const rekeyed = await api(
		'POST',
		`/api/v1/orgs/${orgId}/keys/rekey`,
		owner,
		{
			keyId: 2,
			publicKey: b64(o2.publicKey),
			grants: [{ memberId: ownerId, envelope: WRAP }, ...more].map(
				(g) => ({ ...g, keyId: keyIdOf(g.memberId) })
			),
			teamOrgGrants,
			vaultOrgGrants: vaults.map((v) => ({
				vaultId: v.id,
				keyVersion: v.keyVersion,
				envelope: WRAP,
			})),
		}
	);
	expect(rekeyed.statusCode).toBe(204);
	return o2;
}

const rotateEvents = (orgId: string) =>
	prisma.auditEvent.findMany({
		where: { orgId, action: 'member.key.rotate' },
	});

beforeAll(() => {
	initSync({
		module: readFileSync(
			new URL(
				'../../../../packages/core-wasm/pkg/core_bg.wasm',
				import.meta.url
			)
		),
	});
});

beforeEach(async () => {
	await resetDatabase();
});

test('a member rotates their stale membership key while the org key is stale: every vault, team key and org key envelope is replaced, no recovery wrap, stale is cleared, the vault is marked again', async () => {
	const ctx = await setup();
	const { ada, orgId, adaId, vaultId, teamId } = ctx;
	await loseHolder(ctx);
	await prisma.recoveryRequest.create({
		data: {
			orgId,
			memberId: adaId,
			userKeyId: 2,
			membershipKeyId: 1,
			recoveryOrgKeyId: 1,
		},
	});

	const envs = await envelopesOf(ada, orgId);
	expect(envs.vaultGrants).toEqual([
		{ vaultId, keyVersion: 1, envelope: expect.any(String) },
	]);
	expect(envs.teamKeyGrants).toEqual([
		{ teamId, keyId: 1, envelope: expect.any(String) },
	]);
	expect(envs.orgKeyGrants).toEqual([
		{ keyId: 1, envelope: expect.any(String) },
	]);
	// Rotated meanwhile (wrapped to the stale key): one more round.
	await prisma.vault.update({
		where: { id: vaultId },
		data: { keyStale: false },
	});
	const { exposedAt } = await prisma.vault.findUniqueOrThrow({
		where: { id: vaultId },
	});

	// No recovery wrap to the stale org key: a departed holder could open it.
	expect(codeOf(await rotate(ada, orgId, bodyFor(envs)))).toEqual([
		409,
		'RO-ORD',
	]);
	expect(
		(await rotate(ada, orgId, bodyFor(envs, { recovery: null }))).statusCode
	).toBe(204);

	expect(await keyOf(adaId)).toMatchObject({
		keyId: 2,
		publicKey: new Uint8Array(Buffer.from(pub(20), 'base64')),
		privateWrap: NEW,
		recoveryWrap: null,
		recoveryOrgKeyId: null,
		stale: false,
	});
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true, exposedAt });
	const after = await envelopesOf(ada, orgId);
	for (const g of [
		...after.vaultGrants,
		...after.teamKeyGrants,
		...after.orgKeyGrants,
	]) {
		expect(g.envelope).toBe(NEW);
	}
	expect(
		await prisma.recoveryRequest.count({ where: { memberId: adaId } })
	).toBe(0);
	const events = await rotateEvents(orgId);
	expect(events).toHaveLength(1);
	expect(events[0]).toMatchObject({
		actorUserId: ada.id,
		targetType: 'member',
		targetId: adaId,
		data: { keyId: 2 },
	});
});

test('an incomplete set is K-SET, a wrong key id M-VER, a stale org key RO-ORD, a missing or old recovery wrap with recovery on RO-VER; nothing changes', async () => {
	const ctx = await setup();
	const { ada, orgId, adaId } = ctx;

	const snapshot = async () => ({
		key: await keyOf(adaId),
		envs: await envelopesOf(ada, orgId),
		requests: await prisma.keyRequest.findMany({ orderBy: { id: 'asc' } }),
		events: await rotateEvents(orgId),
	});

	// The org key is stale: it must rotate first.
	await prisma.orgKey.update({ where: { orgId }, data: { stale: true } });
	const first = await snapshot();
	const stale = bodyFor(first.envs, {
		recovery: { orgKeyId: 1, envelope: RECOVERY },
	});
	expect(codeOf(await rotate(ada, orgId, stale))).toEqual([409, 'RO-ORD']);
	expect(await snapshot()).toEqual(first);
	await loseHolder(ctx);
	// Ada's key is stale: the new org key is not wrapped to it.
	await rekey(ctx);

	const before = await snapshot();
	const { envs } = before;
	for (const [body, code] of [
		[bodyFor(envs, { vaultGrants: [] }), 'K-SET'],
		[bodyFor(envs, { teamKeyGrants: [] }), 'K-SET'],
		[
			bodyFor(envs, {
				orgKeyGrants: [
					...envs.orgKeyGrants,
					{ keyId: 1, envelope: NEW },
				],
			}),
			'K-SET',
		],
		[bodyFor(envs, { keyId: 1 }), 'M-VER'],
		[bodyFor(envs, { keyId: 3 }), 'M-VER'],
		[bodyFor(envs, { recovery: null }), 'RO-VER'],
		[
			bodyFor(envs, { recovery: { orgKeyId: 1, envelope: RECOVERY } }),
			'RO-VER',
		],
	] as const) {
		expect(codeOf(await rotate(ada, orgId, body))).toEqual([409, code]);
	}
	expect(await snapshot()).toEqual(before);
	expect(before.events).toHaveLength(0);
});

test('a rotation too large for one request sends vault grants ahead in pages; only those for its own new key count', async () => {
	const ctx = await setup();
	const { ada, orgId, adaId } = ctx;
	const second = await createOrgVault(ada, orgId);
	expect(second.statusCode).toBe(201);
	await loseHolder(ctx);
	await rekey(ctx);
	const envs = await envelopesOf(ada, orgId);
	expect(envs.vaultGrants).toHaveLength(2);
	const rewrap = (grants: Envelopes['vaultGrants']) =>
		grants.map((g) => ({ ...g, envelope: NEW }));
	const [ahead, rest] = [
		rewrap(envs.vaultGrants.slice(0, 1)),
		rewrap(envs.vaultGrants.slice(1)),
	];
	const stage = (publicKey: string, vaultGrants: unknown[], keyId = 2) =>
		api(
			'POST',
			`/api/v1/orgs/${orgId}/membership-key/rotate/vault-grants`,
			ada,
			{ keyId, publicKey, vaultGrants }
		);

	// Not the next key id; a grant that is not hers.
	expect(codeOf(await stage(pub(20), ahead, 3))).toEqual([409, 'M-VER']);
	expect(
		codeOf(await stage(pub(20), [{ ...ahead[0], vaultId: uuid7() }]))
	).toEqual([409, 'K-SET']);
	// Sent ahead for another new key (an earlier try): it does not count.
	expect((await stage(pub(21), ahead)).statusCode).toBe(204);
	const body = bodyFor(envs, { vaultGrants: rest });
	expect(codeOf(await rotate(ada, orgId, body))).toEqual([409, 'K-SET']);
	expect((await keyOf(adaId)).keyId).toBe(1);

	// Sent ahead for this key: the rotation takes the page and its own rest.
	// Sent once and, after a lost answer, again: both 204, one rewrap.
	const first = await stage(pub(20), ahead);
	expect(first.statusCode).toBe(204);
	const again = await stage(pub(20), ahead);
	expect(again.statusCode).toBe(204);
	expect(await prisma.membershipRewrap.count()).toBe(1);
	expect((await rotate(ada, orgId, body)).statusCode).toBe(204);
	expect(
		(await envelopesOf(ada, orgId)).vaultGrants.map((g) => g.envelope)
	).toEqual([NEW, NEW]);
	expect(await keyOf(adaId)).toMatchObject({ keyId: 2, stale: false });
	expect(await prisma.membershipRewrap.count()).toBe(0);
});

test('a deleted vault takes the grants sent ahead for it along', async () => {
	const ctx = await setup();
	const { ada, orgId } = ctx;
	const secondId = uuid7();
	expect(
		(await createOrgVault(ada, orgId, { id: secondId })).statusCode
	).toBe(201);
	await loseHolder(ctx);
	await rekey(ctx);
	const ahead = (await envelopesOf(ada, orgId)).vaultGrants
		.filter((g) => g.vaultId === secondId)
		.map((g) => ({ ...g, envelope: NEW }));
	expect(
		(
			await api(
				'POST',
				`/api/v1/orgs/${orgId}/membership-key/rotate/vault-grants`,
				ada,
				{ keyId: 2, publicKey: pub(20), vaultGrants: ahead }
			)
		).statusCode
	).toBe(204);
	const { revision } = await prisma.vault.findUniqueOrThrow({
		where: { id: secondId },
	});
	expect(
		(
			await api('DELETE', `/api/v1/vaults/${secondId}`, ada, undefined, {
				'if-match': `"${revision}"`,
			})
		).statusCode
	).toBe(204);
	expect(await prisma.membershipRewrap.count()).toBe(0);
	// The rotation needs only the grants still there.
	const envs = await envelopesOf(ada, orgId);
	expect((await rotate(ada, orgId, bodyFor(envs))).statusCode).toBe(204);
});

test('after org key rotation and membership rotation the old org key opens neither the new recovery wrap nor anything wrapped to the new membership key', async () => {
	const ctx = await setup();
	const { ada, orgId, adaId, o1, m1, vaultId, teamId, recovery } = ctx;
	await loseHolder(ctx);

	// Ada's client opens every envelope with m1 and wraps it to m2, first:
	// the new org key then goes to m2 only.
	const m2 = newKeyPair();
	const envs = await envelopesOf(ada, orgId);
	const response = await rotate(ada, orgId, {
		keyId: 2,
		publicKey: b64(m2.publicKey),
		privateWrap: WRAP,
		recovery: null,
		vaultGrants: envs.vaultGrants.map((g) => ({
			...g,
			envelope: wrapVaultKey(
				unwrapVaultKey(m1.handle, g.envelope, g.vaultId, g.keyVersion),
				m2.publicKey,
				g.vaultId,
				g.keyVersion
			),
		})),
		teamKeyGrants: envs.teamKeyGrants.map((g) => ({
			...g,
			envelope: wrapTeamKey(
				unwrapTeamKey(
					m1.handle,
					g.envelope,
					g.teamId,
					g.keyId,
					'member',
					adaId
				),
				m2.publicKey,
				g.teamId,
				g.keyId,
				'member',
				adaId
			),
		})),
		// The stale org key's grant (a placeholder here) goes with the rekey.
		orgKeyGrants: envs.orgKeyGrants.map((g) => ({ ...g, envelope: NEW })),
	});
	expect(response.statusCode).toBe(204);
	const o2 = newKeyPair();
	await rekey(
		ctx,
		[
			{
				memberId: adaId,
				envelope: wrapOrgKey(o2.handle, m2.publicKey, orgId, 2, adaId),
			},
		],
		[],
		o2
	);
	// Ada's client wraps m2 to the new org key once it is there.
	const wrapped = await api(
		'PUT',
		`/api/v1/orgs/${orgId}/membership-key/recovery`,
		ada,
		{
			orgKeyId: 2,
			envelope: wrapMembershipRecovery(
				m2.handle,
				o2.publicKey,
				orgId,
				2,
				adaId,
				2
			),
		}
	);
	expect(wrapped.statusCode).toBe(204);

	// Whoever kept o1 opens the old recovery wrap and gets m1...
	const leaked = unwrapMembershipRecovery(
		o1.handle,
		recovery,
		orgId,
		1,
		adaId,
		1
	);
	expect(publicKeyOf(leaked)).toEqual(m1.publicKey);
	// ...but neither the new recovery wrap...
	const key = await keyOf(adaId);
	for (const orgKeyId of [1, 2]) {
		expect(() =>
			unwrapMembershipRecovery(
				o1.handle,
				key.recoveryWrap!,
				orgId,
				orgKeyId,
				adaId,
				2
			)
		).toThrow();
	}
	// ...nor anything wrapped to m2.
	const after = await envelopesOf(ada, orgId);
	const [vault] = after.vaultGrants;
	const [team] = after.teamKeyGrants;
	const [org] = after.orgKeyGrants;
	expect(() =>
		unwrapVaultKey(leaked, vault.envelope, vaultId, vault.keyVersion)
	).toThrow();
	expect(() =>
		unwrapTeamKey(
			leaked,
			team.envelope,
			teamId,
			team.keyId,
			'member',
			adaId
		)
	).toThrow();
	expect(() =>
		unwrapOrgKey(leaked, org.envelope, orgId, org.keyId, adaId)
	).toThrow();

	// The new org key opens the new recovery wrap, and m2 everything.
	const opened = unwrapMembershipRecovery(
		o2.handle,
		key.recoveryWrap!,
		orgId,
		2,
		adaId,
		2
	);
	expect(publicKeyOf(opened)).toEqual(m2.publicKey);
	expect(Buffer.from(key.publicKey)).toEqual(Buffer.from(m2.publicKey));
	unwrapVaultKey(opened, vault.envelope, vaultId, vault.keyVersion);
	unwrapTeamKey(opened, team.envelope, teamId, team.keyId, 'member', adaId);
	expect(
		publicKeyOf(unwrapOrgKey(opened, org.envelope, orgId, 2, adaId))
	).toEqual(o2.publicKey);
});

test('open team_key and org_key requests for the member follow the new membership key id', async () => {
	const owner = await account('owner');
	const ada = await account('ada');
	const orgId = await createOrg(owner);
	await setKeys(owner, orgId);
	const ownerId = await memberId(orgId, owner);
	const adaId = await join(owner, orgId, ada, 'admin');
	await setMembershipKey(ada, orgId, pub(2));
	const teamId = uuid7();
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, owner, {
		id: teamId,
		name: 'Ops',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{ granteeType: 'member', granteeId: ownerId, envelope: WRAP },
				{
					granteeType: 'org',
					granteeId: orgId,
					envelope: WRAP,
					orgKeyId: 1,
				},
			],
		},
	});
	expect(team.statusCode).toBe(201);
	const added = await api('POST', `/api/v1/teams/${teamId}/members`, owner, {
		memberId: adaId,
	});
	expect(added.statusCode).toBe(204);
	const old = await prisma.keyRequest.findMany({
		where: { memberId: adaId },
	});
	expect(old.map((r) => r.kind).sort()).toEqual(['org_key', 'team_key']);

	const envs = await envelopesOf(ada, orgId);
	expect(envs).toEqual({
		vaultGrants: [],
		teamKeyGrants: [],
		orgKeyGrants: [],
	});
	// Recovery is off: no recovery wrap.
	expect(
		codeOf(await rotate(ada, orgId, bodyFor(envs, { publicKey: pub(21) })))
	).toEqual([409, 'RC-OFF']);
	expect(
		(
			await rotate(
				ada,
				orgId,
				bodyFor(envs, { publicKey: pub(21), recovery: null })
			)
		).statusCode
	).toBe(204);

	const now = await prisma.keyRequest.findMany({
		where: { memberId: adaId },
	});
	expect(now.map((r) => r.kind).sort()).toEqual(['org_key', 'team_key']);
	expect(now.some((r) => old.some((o) => o.id === r.id))).toBe(false);
	// A wrap made for the old membership key finds its request gone.
	const stale = await api(
		'POST',
		`/api/v1/key-requests/${old[0].id}`,
		owner,
		{
			envelope: WRAP,
			orgKeyId: 1,
		}
	);
	expect(codeOf(stale)).toEqual([404, 'KR-NF']);

	const listed = (await api('GET', '/api/v1/key-requests', owner)).json<
		{ kind: string; member?: { memberId: string; key: unknown } }[]
	>();
	const forAda = listed.filter((r) => r.member?.memberId === adaId);
	expect(forAda.map((r) => r.kind).sort()).toEqual(['org_key', 'team_key']);
	for (const r of forAda) {
		expect(r.member!.key).toEqual({ keyId: 2, publicKey: pub(21) });
	}
	expect(await keyOf(adaId)).toMatchObject({
		recoveryWrap: null,
		recoveryOrgKeyId: null,
		stale: false,
	});
});

test('a membership rotation during a vault rotation keeps the vault rotation completable', async () => {
	const { ada, orgId, adaId, vaultId } = await setup();
	const info = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, ada);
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
		ada,
		{
			fromVersion: 1,
			toVersion: 2,
			name: SEALED,
			link: SEALED,
			grants: recipients.map((r) => ({ ...r, envelope: WRAP })),
		}
	);
	expect(started.statusCode).toBe(204);

	const envs = await envelopesOf(ada, orgId);
	expect(envs.vaultGrants.map((g) => `${g.vaultId}:${g.keyVersion}`)).toEqual(
		[`${vaultId}:1`, `${vaultId}:2`]
	);
	expect(
		(
			await rotate(
				ada,
				orgId,
				bodyFor(envs, { recovery: { orgKeyId: 1, envelope: RECOVERY } })
			)
		).statusCode
	).toBe(204);

	const again = await api('GET', `/api/v1/vaults/${vaultId}/rotation`, ada);
	expect(
		again
			.json<{ recipients: { granteeId: string; keyId: number }[] }>()
			.recipients.find((r) => r.granteeId === adaId)?.keyId
	).toBe(2);
	const done = await api(
		'POST',
		`/api/v1/vaults/${vaultId}/rotation/complete`,
		ada,
		{ toVersion: 2 }
	);
	expect(done.statusCode).toBe(204);
	expect(
		await prisma.vaultGrant.findMany({
			where: { vaultId, granteeType: 'member', granteeId: adaId },
			select: { keyVersion: true, envelope: true },
		})
	).toEqual([{ keyVersion: 2, envelope: NEW }]);
});

test('a share to a member names the membership key it is wrapped to: the old one after a rotation is 409 M-VER', async () => {
	const { owner, ada, orgId, adaId } = await setup();
	const vaultId = uuid7();
	const created = await api('POST', '/api/v1/vaults', owner, {
		id: vaultId,
		name: SEALED,
		keyVersion: 1,
		orgId,
		grant: { envelope: WRAP },
		orgGrant: { envelope: WRAP, orgKeyId: 1 },
	});
	expect(created.statusCode).toBe(201);
	const rotated = await rotate(
		ada,
		orgId,
		bodyFor(await envelopesOf(ada, orgId), {
			recovery: { orgKeyId: 1, envelope: RECOVERY },
		})
	);
	expect(rotated.statusCode).toBe(204);

	const share = (membershipKeyId?: number) =>
		api('POST', `/api/v1/vaults/${vaultId}/grants`, owner, {
			memberId: adaId,
			membershipKeyId,
			role: 'read',
			keyVersion: 1,
			envelope: NEW,
		});
	expect(codeOf(await share())).toEqual([400, 'V-IP']);
	expect(codeOf(await share(1))).toEqual([409, 'M-VER']);
	expect(
		await prisma.vaultGrant.count({
			where: { vaultId, granteeType: 'member', granteeId: adaId },
		})
	).toBe(0);
	expect((await share(2)).statusCode).toBe(201);
});

test('departed admin: the org rekey and the team rotation skip a stale membership key, whose member gets both keys by request after rotating it; a vault rotated to the stale key is marked again', async () => {
	const ctx = await setup();
	const { owner, ada, orgId, ownerId, adaId, vaultId, teamId } = ctx;
	if (
		(await prisma.teamMember.count({
			where: { teamId, userId: ada.id },
		})) === 0
	) {
		const added = await api(
			'POST',
			`/api/v1/teams/${teamId}/members`,
			owner,
			{ memberId: adaId }
		);
		expect(added.statusCode).toBe(204);
	}
	await loseHolder(ctx);

	// Ada is offline: the rekey goes to the owner (fresh key) only.
	const info = await api('GET', `/api/v1/orgs/${orgId}/keys/rekey`, owner);
	const listedRecipients = info.json<{
		recipients: { memberId: string; keyId: number }[];
	}>().recipients;
	expect(listedRecipients).toEqual([
		expect.objectContaining({ memberId: ownerId }),
	]);
	const rekeyBody = (grants: { memberId: string; envelope: string }[]) => ({
		keyId: 2,
		publicKey: pub(30),
		grants: grants.map((g) => ({
			...g,
			keyId:
				listedRecipients.find((r) => r.memberId === g.memberId)
					?.keyId ?? 1,
		})),
		teamOrgGrants: [{ teamId, envelope: WRAP }],
		vaultOrgGrants: [{ vaultId, keyVersion: 1, envelope: WRAP }],
	});
	const postRekey = (grants: { memberId: string; envelope: string }[]) =>
		api(
			'POST',
			`/api/v1/orgs/${orgId}/keys/rekey`,
			owner,
			rekeyBody(grants)
		);
	expect(
		codeOf(
			await postRekey([
				{ memberId: ownerId, envelope: WRAP },
				{ memberId: adaId, envelope: WRAP },
			])
		)
	).toEqual([409, 'RO-SET']);
	// A caller with a stale membership key rotates it first.
	await prisma.membershipKey.update({
		where: { memberId: ownerId },
		data: { stale: true },
	});
	expect(
		codeOf(await postRekey([{ memberId: ownerId, envelope: WRAP }]))
	).toEqual([409, 'RO-ORD']);
	await prisma.membershipKey.update({
		where: { memberId: ownerId },
		data: { stale: false },
	});
	expect(
		(await postRekey([{ memberId: ownerId, envelope: WRAP }])).statusCode
	).toBe(204);

	// Ada's org_key request exists but waits for her rotation.
	const orgRequest = await prisma.keyRequest.findFirstOrThrow({
		where: { memberId: adaId, kind: 'org_key' },
	});
	expect(orgRequest.keyId).toBe(2);
	const listed = async () =>
		(await api('GET', '/api/v1/key-requests', owner))
			.json<
				{ id: string; kind: string; member?: { memberId: string } }[]
			>()
			.filter((r) => r.member?.memberId === adaId);
	expect(await listed()).toEqual([]);
	const fulfil = (id: string) =>
		api('POST', `/api/v1/key-requests/${id}`, owner, { envelope: WRAP });
	expect(codeOf(await fulfil(orgRequest.id))).toEqual([409, 'RO-ORD']);

	// The team key (stale with the org key) rotates past ada as well.
	const teamInfo = await api(
		'GET',
		`/api/v1/teams/${teamId}/rotation`,
		owner
	);
	expect(teamInfo.statusCode).toBe(200);
	const { recipients } = teamInfo.json<{
		recipients: { granteeType: string; granteeId: string; keyId: number }[];
	}>();
	expect(recipients.map((r) => r.granteeType)).toEqual(['org']);
	const teamRotated = await api(
		'POST',
		`/api/v1/teams/${teamId}/rotation`,
		owner,
		{
			fromKeyId: 1,
			toKeyId: 2,
			publicKey: pub(31),
			grants: recipients.map((r) => ({ ...r, envelope: WRAP })),
			vaultGrants: [],
		}
	);
	expect(teamRotated.statusCode).toBe(204);
	const teamRequest = await prisma.keyRequest.findFirstOrThrow({
		where: { memberId: adaId, kind: 'team_key' },
	});
	expect(teamRequest.keyId).toBe(2);
	expect(codeOf(await fulfil(teamRequest.id))).toEqual([409, 'RO-ORD']);

	// The vault rotates with ada's stale key among the recipients.
	const vaultInfo = await api(
		'GET',
		`/api/v1/vaults/${vaultId}/rotation`,
		owner
	);
	expect(vaultInfo.statusCode).toBe(200);
	const vaultRecipients = vaultInfo.json<{
		recipients: { granteeId: string; keyId: number }[];
	}>().recipients;
	expect(vaultRecipients.find((r) => r.granteeId === adaId)?.keyId).toBe(1);
	expect(
		(
			await api('POST', `/api/v1/vaults/${vaultId}/rotation`, owner, {
				fromVersion: 1,
				toVersion: 2,
				name: SEALED,
				link: SEALED,
				grants: vaultRecipients.map((r) => ({ ...r, envelope: WRAP })),
			})
		).statusCode
	).toBe(204);
	expect(
		(
			await api(
				'POST',
				`/api/v1/vaults/${vaultId}/rotation/complete`,
				owner,
				{ toVersion: 2 }
			)
		).statusCode
	).toBe(204);
	const rotatedVault = await prisma.vault.findUniqueOrThrow({
		where: { id: vaultId },
	});
	expect(rotatedVault.keyStale).toBe(false);

	// Ada comes back and rotates: recovery wrap to the new org key.
	const envs = await envelopesOf(ada, orgId);
	expect(envs.teamKeyGrants).toEqual([]);
	expect(envs.orgKeyGrants).toEqual([]);
	expect(
		(
			await rotate(
				ada,
				orgId,
				bodyFor(envs, { recovery: { orgKeyId: 2, envelope: RECOVERY } })
			)
		).statusCode
	).toBe(204);
	// The vault key ada's stale key opened: one more round, no exposure.
	expect(
		await prisma.vault.findUniqueOrThrow({ where: { id: vaultId } })
	).toMatchObject({ keyStale: true, exposedAt: rotatedVault.exposedAt });

	// Now her requests are listed and fulfilled: she gets both keys.
	const open = await listed();
	expect(open.map((r) => r.kind).sort()).toEqual(['org_key', 'team_key']);
	for (const r of open) expect((await fulfil(r.id)).statusCode).toBe(204);
	expect(
		await prisma.orgKeyGrant.findMany({
			where: { memberId: adaId },
			select: { keyId: true },
		})
	).toEqual([{ keyId: 2 }]);
	expect(
		await prisma.teamKeyGrant.findMany({
			where: { teamId, granteeType: 'member', granteeId: adaId },
			select: { keyId: true },
		})
	).toEqual([{ keyId: 2 }]);
});

test('a team whose members all have stale membership keys does not rotate to nobody: RO-ORD', async () => {
	const ctx = await setup();
	const { owner, ada, orgId, adaId, teamId } = ctx;
	if (
		(await prisma.teamMember.count({
			where: { teamId, userId: ada.id },
		})) === 0
	) {
		const added = await api(
			'POST',
			`/api/v1/teams/${teamId}/members`,
			owner,
			{ memberId: adaId }
		);
		expect(added.statusCode).toBe(204);
	}
	await prisma.orgKey.update({
		where: { orgId },
		data: { adminsSeeAllVaults: false },
	});
	await prisma.teamKeyGrant.deleteMany({
		where: { teamId, granteeType: 'org' },
	});
	const ownerId = ctx.ownerId;
	await prisma.teamKeyGrant.create({
		data: {
			teamId,
			granteeType: 'member',
			granteeId: ownerId,
			keyId: 1,
			envelope: WRAP,
		},
	});
	await prisma.membershipKey.updateMany({
		where: { orgId, memberId: { not: ownerId } },
		data: { stale: true },
	});
	await prisma.teamKey.update({ where: { teamId }, data: { stale: true } });
	const info = await api('GET', `/api/v1/teams/${teamId}/rotation`, owner);
	expect(codeOf(info)).toEqual([409, 'RO-ORD']);
});
