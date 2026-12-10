import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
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

/// The rights matrix of organisation vaults (review focus 2): every vault,
/// item, grant, sync and audit route for every kind of caller. D36 is on; the
/// vault V has the member grants manage/write/read, the org grant and the
/// team grant write of team T (2b).

const ACTORS = [
	'owner', // owner with the org key: manage through the org grant
	'adminNoKey', // admin still waiting for the org key: no path
	'admin', // admin with the org key: manage through the org grant
	'manager', // member grant manage
	'writer', // member grant write
	'reader', // member grant read
	'outsider', // owner of another organisation
	'removed', // removed from the organisation, session still open
	'teamWriter', // in team T with its key: write through the team grant
	'teamNoKey', // in team T, still waiting for the team key: no path
	'teamRemoved', // taken out of team T (had its key): no path
] as const;
type Actor = (typeof ACTORS)[number];

const who = {} as Record<Actor, Who>;
const members = {} as Record<Actor, string>;
let orgId = '';
let teamId = '';
let V = '';
let E = ''; // an empty vault with the same grants, for the delete
let I = '';
const grantOf = {} as Record<'reader', string>;

const ITEM = {
	itemKey: SEALED,
	itemKeyVersion: 1,
	vaultKeyVersion: 1,
	schemaVersion: 1,
	data: SEALED,
};
const ifMatch = { 'if-match': '"1"' };

beforeAll(async () => {
	await resetDatabase();
	for (const actor of ACTORS) who[actor] = await account(actor);
	orgId = await createOrg(who.owner);
	await setKeys(who.owner, orgId);
	members.owner = await memberId(orgId, who.owner);
	members.admin = await join(who.owner, orgId, who.admin, 'admin');
	await setMembershipKey(who.admin, orgId, pub(3));
	await grantOrgKeys(who.owner);
	// Joins after the grant round: their org_key request stays open.
	members.adminNoKey = await join(who.owner, orgId, who.adminNoKey, 'admin');
	await setMembershipKey(who.adminNoKey, orgId, pub(4));
	for (const actor of ['manager', 'writer', 'reader', 'removed'] as const) {
		members[actor] = await join(who.owner, orgId, who[actor], 'member');
		await setMembershipKey(who[actor], orgId);
	}
	const removed = await removeMember(who.owner, orgId, members.removed);
	expect(removed.statusCode).toBe(200);
	for (const actor of ['teamWriter', 'teamNoKey', 'teamRemoved'] as const) {
		members[actor] = await join(who.owner, orgId, who[actor], 'member');
		await setMembershipKey(who[actor], orgId);
	}
	const team = await api('POST', `/api/v1/orgs/${orgId}/teams`, who.owner, {
		id: uuid7(),
		name: 'T',
		key: {
			keyId: 1,
			publicKey: pub(7),
			grants: [
				{
					granteeType: 'member',
					granteeId: members.owner,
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
	expect(team.statusCode).toBe(201);
	teamId = team.json<{ id: string }>().id;
	for (const actor of ['teamWriter', 'teamNoKey', 'teamRemoved'] as const) {
		const added = await api(
			'POST',
			`/api/v1/teams/${teamId}/members`,
			who.owner,
			{ memberId: members[actor] }
		);
		expect(added.statusCode).toBe(204);
	}
	for (const actor of ['teamWriter', 'teamRemoved'] as const) {
		await prisma.teamKeyGrant.create({
			data: {
				teamId,
				granteeType: 'member',
				granteeId: members[actor],
				keyId: 1,
				envelope: WRAP,
			},
		});
	}
	const out = await api(
		'DELETE',
		`/api/v1/teams/${teamId}/members/${members.teamRemoved}`,
		who.owner
	);
	expect(out.statusCode).toBe(204);
	const other = await createOrg(who.outsider);
	await setKeys(who.outsider, other);
});

/// An org vault as POST /vaults with D36 on leaves it, plus the grants.
async function vault() {
	const id = uuid7();
	await prisma.vault.create({
		data: {
			id,
			ownerOrgId: orgId,
			name: SEALED,
			grants: {
				create: [
					...(
						[
							['manager', 'manage'],
							['writer', 'write'],
							['reader', 'read'],
						] as const
					).map(([actor, role]) => ({
						granteeType: 'member',
						granteeId: members[actor],
						role,
						keyVersion: 1,
						envelope: WRAP,
					})),
					{
						granteeType: 'org',
						granteeId: orgId,
						role: 'manage',
						keyVersion: 1,
						envelope: WRAP,
					},
					{
						granteeType: 'team',
						granteeId: teamId,
						role: 'write',
						keyVersion: 1,
						envelope: WRAP,
					},
				],
			},
		},
	});
	return id;
}

beforeEach(async () => {
	await prisma.auditEvent.deleteMany();
	await prisma.vault.deleteMany();
	V = await vault();
	E = await vault();
	I = uuid7();
	await prisma.item.create({ data: { id: I, vaultId: V, ...ITEM } });
	grantOf.reader = (
		await prisma.vaultGrant.findFirstOrThrow({
			where: { vaultId: V, granteeId: members.reader },
		})
	).id;
});

/// Everything a refused call must leave as it was.
const snapshot = async () =>
	JSON.stringify(
		await Promise.all([
			prisma.vault.findMany({ orderBy: { id: 'asc' } }),
			prisma.vaultGrant.findMany({ orderBy: { id: 'asc' } }),
			prisma.item.findMany({ orderBy: { id: 'asc' } }),
			prisma.itemHistory.count(),
			prisma.itemUserMeta.count(),
			prisma.keyRequest.count(),
			prisma.auditEvent.count(),
		])
	);

type Call = [
	'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
	string,
	unknown?,
	Record<string, string>?,
];

// Expected status per caller, columns in the order of ACTORS.
// prettier-ignore
const MATRIX: [string, () => Call, number[]][] = [
	//                                                                                                    own  aNK  adm  man  wri  rea  out  rem  tW   tNK  tRm
	['create org vault', () => ['POST', '/api/v1/vaults', { id: uuid7(), name: SEALED, keyVersion: 1, orgId, grant: { envelope: WRAP }, orgGrant: { envelope: WRAP, orgKeyId: 1 } }],
	                                                                                                      [201, 201, 201, 201, 201, 201, 404, 404, 201, 201, 201]],
	['rename vault', () => ['PATCH', `/api/v1/vaults/${V}`, { name: SEALED }, ifMatch],                  [200, 404, 200, 200, 403, 403, 404, 404, 403, 404, 404]],
	['delete vault', () => ['DELETE', `/api/v1/vaults/${E}`, undefined, ifMatch],                        [204, 404, 204, 204, 403, 403, 404, 404, 403, 404, 404]],
	['list grants', () => ['GET', `/api/v1/vaults/${V}/grants`],                                         [200, 404, 200, 200, 403, 403, 404, 404, 403, 404, 404]],
	['grant', () => ['POST', `/api/v1/vaults/${V}/grants`, { memberId: members.adminNoKey, membershipKeyId: 1, role: 'read', keyVersion: 1, envelope: WRAP }],
	                                                                                                      [201, 404, 201, 201, 403, 403, 404, 404, 403, 404, 404]],
	['change a grant', () => ['PATCH', `/api/v1/vaults/${V}/grants/${grantOf.reader}`, { role: 'write' }], [204, 404, 204, 204, 403, 403, 404, 404, 403, 404, 404]],
	['revoke a grant', () => ['DELETE', `/api/v1/vaults/${V}/grants/${grantOf.reader}`],                 [204, 404, 204, 204, 403, 403, 404, 404, 403, 404, 404]],
	['create item', () => ['POST', `/api/v1/vaults/${V}/items`, { id: uuid7(), ...ITEM }],               [201, 404, 201, 201, 201, 403, 404, 404, 201, 404, 404]],
	['import items', () => ['POST', `/api/v1/vaults/${V}/items/import`, { items: [{ id: uuid7(), ...ITEM }] }],
	                                                                                                      [201, 404, 201, 201, 201, 403, 404, 404, 201, 404, 404]],
	['update item', () => ['PUT', `/api/v1/items/${I}`, { data: SEALED, schemaVersion: 1 }, ifMatch],   [200, 404, 200, 200, 200, 403, 404, 404, 200, 404, 404]],
	['trash item', () => ['POST', `/api/v1/items/${I}/trash`, undefined, ifMatch],                       [200, 404, 200, 200, 200, 403, 404, 404, 200, 404, 404]],
	['restore item', () => ['POST', `/api/v1/items/${I}/restore`, undefined, ifMatch],                   [200, 404, 200, 200, 200, 403, 404, 404, 200, 404, 404]],
	// Not in the trash: whoever may write gets as far as 409 IT-TR.
	['purge item', () => ['DELETE', `/api/v1/items/${I}`, undefined, ifMatch],                           [409, 404, 409, 409, 409, 403, 404, 404, 409, 404, 404]],
	['item history', () => ['GET', `/api/v1/items/${I}/history`],                                        [200, 404, 200, 200, 200, 200, 404, 404, 200, 404, 404]],
	['item meta', () => ['PUT', `/api/v1/items/${I}/meta`, { data: SEALED }],                            [200, 404, 200, 200, 200, 200, 404, 404, 200, 404, 404]],
	['vault history export', () => ['GET', `/api/v1/vaults/${V}/history`],                               [200, 404, 200, 200, 200, 200, 404, 404, 200, 404, 404]],
	['audit log', () => ['GET', `/api/v1/orgs/${orgId}/audit`],                                          [200, 200, 200, 403, 403, 403, 404, 404, 403, 403, 403]],
];

describe.each(MATRIX)('%s', (_route, request, expected) => {
	test.each(ACTORS.map((actor, i) => [actor, expected[i]] as const))(
		'%s → %i',
		async (actor, status) => {
			const before = await snapshot();
			const [method, url, payload, headers] = request();
			const response = await api(
				method,
				url,
				who[actor],
				payload,
				headers
			);
			expect(response.statusCode).toBe(status);
			if (status === 403) expect(response.json().code).toBe('A-NATR');
			// A refusal changes nothing.
			if (status >= 400) expect(await snapshot()).toBe(before);
		}
	);
});

// prettier-ignore
const SYNC: [Actor, string | null, boolean][] = [
	// actor          V seen as        org in orgs[]
	['owner',      'org/manage',      true],
	['adminNoKey', null,              true],
	['admin',      'org/manage',      true],
	['manager',    'member/manage',   true],
	['writer',     'member/write',    true],
	['reader',     'member/read',     true],
	['outsider',   null,              false],
	['removed',    null,              false],
	['teamWriter', 'team/write',      true],
	['teamNoKey',  null,              true],
	['teamRemoved', null,             true],
];

test.each(SYNC)(
	'sync for %s: vault %s, organisation listed %s',
	async (actor, seenAs, listed) => {
		const response = await api('GET', '/api/v1/sync', who[actor]);
		expect(response.statusCode).toBe(200);
		const body = response.json<{
			vaults: { id: string; via: string; role: string }[];
			items: { id: string }[];
			orgs: { id: string }[];
		}>();
		const v = body.vaults.find((x) => x.id === V);
		expect(v ? `${v.via}/${v.role}` : null).toBe(seenAs);
		expect(body.items.some((x) => x.id === I)).toBe(seenAs !== null);
		expect(body.orgs.some((o) => o.id === orgId)).toBe(listed);
	}
);
