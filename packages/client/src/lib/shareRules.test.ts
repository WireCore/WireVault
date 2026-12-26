import { describe, expect, it } from 'vitest';
import type { MemberDto } from './orgApi';
import type { ItemGrantDto, PersonDto, TeamDto } from './vaultApi';
import type { DecryptedItem } from '../stores/items';
import { canShare, grantKey, shareCandidates } from './shareRules';

// The web app's ShareItemDialog and the mobile app's M-Eintrag-teilen.
const key = (n: number) => ({ keyId: n, publicKey: `pk${n}` });
const member = (id: string, extra: Partial<MemberDto> = {}): MemberDto => ({
	memberId: `m-${id}`,
	userId: `u-${id}`,
	name: id,
	email: `${id}@example.com`,
	role: 'member',
	joinedAt: '',
	key: { ...key(1), stale: false },
	orgKeyGranted: false,
	recovery: false,
	service: false,
	serviceKind: null,
	...extra,
});
const person = (id: string, k = key(1)): PersonDto => ({
	userId: `u-${id}`,
	name: id,
	email: `${id}@example.com`,
	key: k,
});
const team = (id: string, extra: Partial<TeamDto> = {}): TeamDto => ({
	id,
	name: id,
	kind: 'custom',
	isMember: false,
	key: { ...key(1), stale: false, grant: null, orgGrant: null },
	...extra,
});
const grant = (extra: Partial<ItemGrantDto>): ItemGrantDto => ({
	id: 'g',
	granteeType: 'user',
	granteeId: 'u-mira',
	granteeKeyId: 1,
	name: 'Mira',
	email: 'mira@example.com',
	role: 'read',
	keyVersion: 1,
	createdBy: 'u-me',
	createdAt: '2026-12-15T10:00:00Z',
	...extra,
});

describe('share rules', () => {
	it('offers the people of the own orgs for a private item, not the user or who has it', () => {
		const list = shareCandidates({
			orgId: null,
			members: [],
			people: [
				person('me'),
				person('mira'),
				person('ole', null as never),
			],
			teams: [],
			grants: [grant({ granteeId: 'u-mira' })],
			me: 'u-me',
			allMembers: 'Alle Mitglieder',
		});
		expect(list).toEqual([
			{
				type: 'user',
				id: 'u-ole',
				name: 'ole',
				email: 'ole@example.com',
				key: null,
			},
		]);
	});

	it('offers members and teams of the org, without service accounts and stale team keys', () => {
		const list = shareCandidates({
			orgId: 'o',
			members: [
				member('me', { userId: 'u-me' }),
				member('ada'),
				member('bot', { service: true }),
				member('lene', { key: null }),
			],
			people: [],
			teams: [
				team('t-all', { kind: 'all' }),
				team('t-old', {
					key: {
						...key(1),
						stale: true,
						grant: null,
						orgGrant: null,
					},
				}),
			],
			grants: [],
			me: 'u-me',
			allMembers: 'Alle Mitglieder',
		});
		expect(list.map((c) => [c.type, c.name, c.key])).toEqual([
			['member', 'ada', 'pk1'],
			['member', 'lene', null],
			['team', 'Alle Mitglieder', 'pk1'],
		]);
	});

	it("shows a grant's fingerprint only while its key is still the listed one", () => {
		const lists = { members: [], people: [person('mira')], teams: [] };
		expect(grantKey(grant({}), lists)).toEqual({
			publicKey: 'pk1',
			changed: false,
		});
		expect(grantKey(grant({ granteeKeyId: 2 }), lists)).toEqual({
			publicKey: null,
			changed: true,
		});
	});

	it('lets only a manager of the vault share a live item of their own, never in a suspended vault', () => {
		const items = {
			vaults: [
				{ id: 'v1', role: 'manage' },
				{ id: 'v2', role: 'write' },
				{ id: 'sus', role: 'manage', suspended: true },
			],
			shared: new Map([['shared', {}]]),
		} as unknown as Parameters<typeof canShare>[0];
		const entry = (
			id: string,
			vaultId: string,
			deletedAt: string | null = null
		) => ({ id, vaultId, deletedAt }) as unknown as DecryptedItem;
		expect(canShare(items, entry('a', 'v1'), false)).toBe(true);
		expect(canShare(items, entry('a', 'v1'), true)).toBe(false);
		expect(canShare(items, entry('a', 'v2'), false)).toBe(false);
		expect(canShare(items, entry('a', 'sus'), false)).toBe(false);
		expect(canShare(items, entry('a', 'v1', '2026-12-01'), false)).toBe(
			false
		);
		expect(canShare(items, entry('shared', 'v1'), false)).toBe(false);
	});
});
