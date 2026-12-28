import { describe, expect, it } from 'vitest';
import { parseContract, parseLimits } from '../../src/lib/wirecloud';

/// The `wc` claim of VERTRAG.md 6.2 / 10.4, with a plan.
function claim(overrides: Record<string, unknown> = {}) {
	return {
		ver: 1,
		memberships: [
			{
				company: 'cmp_71b0',
				name: 'Acme GmbH',
				tool_role: 'admin',
				teams: [{ id: 'tm_40aa', name: 'Support' }],
				plan: { key: 'team', limits: { vaults: 10, members: 20 } },
			},
		],
		private_access: false,
		...overrides,
	};
}

const membership = (company: string, tool_role: string) => ({
	company,
	name: company,
	tool_role,
	teams: [],
});

describe('parseContract', () => {
	it('reads the example of VERTRAG 6.2 with a plan', () => {
		expect(parseContract(claim())).toEqual({
			memberships: [
				{
					company: 'cmp_71b0',
					name: 'Acme GmbH',
					toolRole: 'admin',
					teams: [{ id: 'tm_40aa', name: 'Support' }],
					plan: { key: 'team', limits: { vaults: 10, members: 20 } },
				},
			],
			unknownRoles: [],
			privateAccess: false,
			privatePlan: null,
			teamsTruncated: false,
			image: null,
			error: null,
		});
	});

	it('reads the picture of the account; an unusable one is none', () => {
		const image = (account: unknown) =>
			parseContract(claim({ images: { account, orgs: {} } }))?.image;
		expect(image('data:image/webp;base64,UklGRg==')).toBe(
			'data:image/webp;base64,UklGRg=='
		);
		expect(image('https://example.com/me.png')).toBeNull();
		expect(image('data:image/svg+xml;base64,AAAA')).toBeNull();
		expect(image(`data:image/png;base64,${'A'.repeat(16_000)}`)).toBeNull();
		expect(image(7)).toBeNull();
	});

	it('reads private access and the private plan; a membership without plan has none', () => {
		const contract = parseContract(
			claim({
				memberships: [membership('c1', 'member')],
				private_access: true,
				private_plan: { key: 'solo' },
			})
		);
		expect(contract?.memberships[0].plan).toBeNull();
		expect(contract?.privateAccess).toBe(true);
		expect(contract?.privatePlan).toEqual({ key: 'solo', limits: {} });
	});

	it('skips a company with an unknown role and keeps the other', () => {
		const contract = parseContract(
			claim({
				memberships: [
					membership('c1', 'guest'),
					membership('c2', 'owner'),
				],
			})
		);
		expect(contract?.unknownRoles).toEqual(['c1']);
		expect(contract?.memberships.map((m) => m.company)).toEqual(['c2']);
	});

	it('reads teams_truncated', () => {
		expect(parseContract(claim({ teams_truncated: true }))).toMatchObject({
			teamsTruncated: true,
		});
	});

	it('takes over wc.error', () => {
		expect(
			parseContract({ ver: 1, memberships: [], error: 'no_grant' })
		).toMatchObject({ memberships: [], error: 'no_grant' });
	});

	it.each([
		['no ver', { ver: undefined }],
		['ver 2', { ver: 2 }],
		['no memberships', { memberships: undefined }],
		[
			'a duplicate company',
			{
				memberships: [
					membership('c1', 'admin'),
					membership('c1', 'member'),
				],
			},
		],
		[
			'a duplicate company, one with an unknown role',
			{
				memberships: [
					membership('c1', 'guest'),
					membership('c1', 'member'),
				],
			},
		],
		[
			'teams not an array',
			{ memberships: [{ ...membership('c1', 'admin'), teams: 'x' }] },
		],
		[
			'an overlong company id',
			{ memberships: [membership('c'.repeat(192), 'admin')] },
		],
		[
			'too many memberships',
			{
				memberships: Array.from({ length: 101 }, (_, i) =>
					membership(`c${i}`, 'member')
				),
			},
		],
		[
			'too many teams',
			{
				memberships: [
					{
						...membership('c1', 'admin'),
						teams: Array.from({ length: 201 }, (_, i) => ({
							id: `t${i}`,
							name: 't',
						})),
					},
				],
			},
		],
		[
			'a plan without key',
			{
				memberships: [
					{ ...membership('c1', 'admin'), plan: { limits: {} } },
				],
			},
		],
	])('is null for %s', (_name, overrides) => {
		expect(parseContract(claim(overrides))).toBeNull();
	});

	it('is null for something that is not an object', () => {
		for (const value of [undefined, null, 'x', 1, []]) {
			expect(parseContract(value)).toBeNull();
		}
	});
});

describe('parseLimits', () => {
	it('keeps only non-negative integers under the known keys', () => {
		expect(
			parseLimits({ vaults: 5, items: -1, members: 'x', foo: 3 })
		).toEqual({ vaults: 5 });
		expect(parseLimits({ items: 0, members: 1.5 })).toEqual({ items: 0 });
	});

	it('is empty for anything else', () => {
		for (const value of [undefined, null, 'x', 3, [1]]) {
			expect(parseLimits(value)).toEqual({});
		}
	});
});
