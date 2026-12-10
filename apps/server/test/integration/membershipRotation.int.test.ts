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

/// Bob leaves with the org key (org key and ada's key become stale); the
/// owner rotates the org key to `o2`, wrapped to ada's `m1`.
async function loseHolderAndRekey(ctx: Awaited<ReturnType<typeof setup>>) {
	const { owner, orgId, ownerId, adaId, bobId, m1 } = ctx;
	expect((await removeMember(owner, orgId, bobId)).statusCode).toBe(200);
	expect((await keyOf(adaId)).stale).toBe(true);
	const o2 = newKeyPair();
	const info = await api('GET', `/api/v1/orgs/${orgId}/keys/rekey`, owner);
	const { vaults } = info.json<{
		vaults: { id: string; keyVersion: number }[];
	}>();
	const rekeyed = await api(
		'POST',
		`/api/v1/orgs/${orgId}/keys/rekey`,
		owner,
		{
			keyId: 2,
			publicKey: b64(o2.publicKey),
			grants: [
				{ memberId: ownerId, envelope: WRAP },
				{
					memberId: adaId,
					envelope: wrapOrgKey(
						o2.handle,
						m1.publicKey,
						orgId,
						2,
						adaId
					),
				},
			],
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

test('a member rotates their stale membership key: every vault, team key and org key envelope is replaced, a new recovery wrap is stored, stale is cleared', async () => {
	const ctx = await setup();
	const { ada, orgId, adaId, vaultId, teamId } = ctx;
	await loseHolderAndRekey(ctx);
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
		{ keyId: 2, envelope: expect.any(String) },
	]);

	expect((await rotate(ada, orgId, bodyFor(envs))).statusCode).toBe(204);

	expect(await keyOf(adaId)).toMatchObject({
		keyId: 2,
		publicKey: new Uint8Array(Buffer.from(pub(20), 'base64')),
		privateWrap: NEW,
		recoveryWrap: RECOVERY,
		recoveryOrgKeyId: 2,
		stale: false,
	});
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
	await loseHolderAndRekey(ctx);

	const before = await snapshot();
	const { envs } = before;
	for (const [body, code] of [
		[bodyFor(envs, { vaultGrants: [] }), 'K-SET'],
		[bodyFor(envs, { teamKeyGrants: [] }), 'K-SET'],
		[bodyFor(envs, { orgKeyGrants: [] }), 'K-SET'],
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

test('after org key rotation and membership rotation the old org key opens neither the new recovery wrap nor anything wrapped to the new membership key', async () => {
	const ctx = await setup();
	const { ada, orgId, adaId, o1, m1, vaultId, teamId, recovery } = ctx;
	const o2 = await loseHolderAndRekey(ctx);

	// Ada's client opens every envelope with m1 and wraps it to m2.
	const m2 = newKeyPair();
	const envs = await envelopesOf(ada, orgId);
	const response = await rotate(ada, orgId, {
		keyId: 2,
		publicKey: b64(m2.publicKey),
		privateWrap: WRAP,
		recovery: {
			orgKeyId: 2,
			envelope: wrapMembershipRecovery(
				m2.handle,
				o2.publicKey,
				orgId,
				2,
				adaId,
				2
			),
		},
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
		orgKeyGrants: envs.orgKeyGrants.map((g) => ({
			...g,
			envelope: wrapOrgKey(
				unwrapOrgKey(m1.handle, g.envelope, orgId, g.keyId, adaId),
				m2.publicKey,
				orgId,
				g.keyId,
				adaId
			),
		})),
	});
	expect(response.statusCode).toBe(204);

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
