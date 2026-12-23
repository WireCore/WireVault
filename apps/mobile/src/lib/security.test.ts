import type { HealthResults } from '@wirevault/client/stores/health';
import type { DecryptedItem, VaultInfo } from '@wirevault/client/stores/items';
import { expect, it } from 'vitest';
import { leakedItems, securityReport } from './security';

const entry = (id: string, title: string) =>
	({ id, item: { title } }) as unknown as DecryptedItem;
const items = new Map(
	[
		entry('gh', 'GitHub'),
		entry('nl', 'Newsletter'),
		entry('sa', 'Stromanbieter'),
		entry('st', 'Steuerportal'),
		entry('fk', 'Firmenkarte'),
		entry('gr', 'Grafana'),
	].map((e) => [e.id, e])
);
const results: HealthResults = {
	leaked: [
		{ itemId: 'nl', fieldId: 'password', count: 14 },
		{ itemId: 'gh', fieldId: 'password', count: 2 },
		{ itemId: 'gh', fieldId: 'token', count: 1 },
		{ itemId: 'sa', fieldId: 'password', count: 1 },
	],
	weak: ['gr'],
	reused: [['gh', 'nl']],
	unchecked: 0,
	expiring: [
		{
			itemId: 'fk',
			fieldId: 'expiry',
			at: Date.UTC(2027, 2, 1),
			expired: false,
		},
		{ itemId: 'gone', fieldId: 'expiry', at: 0, expired: true },
	],
	twoFactor: ['gr'],
};
const vaults = [
	{ id: 'v', exposedAt: '2026-12-12T09:00:00Z' },
] as unknown as VaultInfo[];

it('maps the health results to the board: counts and sections by title', () => {
	const report = securityReport({
		results,
		exposed: [{ vaultId: 'v', itemIds: ['st', 'fk'] }],
		stale: [],
		items,
		vaults,
		locale: 'de',
	});
	expect(report.counts).toEqual({ leaked: 3, weak: 1, reused: 2 });
	expect(report.sections.map((s) => s.key)).toEqual([
		'leaked',
		'exposed',
		'weak',
		'reused',
		'expiring',
		'twoFactor',
	]);
	expect(report.sections[0].rows).toEqual([
		{ id: 'gh', detail: { key: 'breaches', count: 2 } },
		{ id: 'nl', detail: { key: 'breaches', count: 14 } },
		{ id: 'sa', detail: { key: 'breach', count: 1 } },
	]);
	expect(report.sections[1].rows).toEqual([
		{ id: 'fk', detail: { key: 'exposed', date: '12.12.2026' } },
		{ id: 'st', detail: { key: 'exposed', date: '12.12.2026' } },
	]);
	// An item that is gone stays out.
	expect(report.sections[4].rows).toEqual([
		{ id: 'fk', detail: { key: 'expiresOn', date: '01.03.2027' } },
	]);
});

it('has no sections before the first check, except what the store knows', () => {
	const report = securityReport({
		results: null,
		exposed: [],
		stale: ['gr'],
		items,
		vaults,
		locale: 'en',
	});
	expect(report.counts).toEqual({ leaked: 0, weak: 0, reused: 0 });
	expect(report.sections).toEqual([
		{ key: 'stale', rows: [{ id: 'gr', detail: null }] },
	]);
});

it('counts leaked items once, with their highest count', () => {
	expect([...leakedItems(results)]).toEqual([
		['nl', 14],
		['gh', 2],
		['sa', 1],
	]);
	expect(leakedItems(null).size).toBe(0);
});
