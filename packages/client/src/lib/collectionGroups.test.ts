import { expect, test } from 'vitest';
import type { DataScope } from '../stores/data';
import type { DecryptedItem, VaultInfo } from '../stores/items';
import { groupsOf } from './collectionGroups';

const node = (id: string, name: string, parentId: string | null = null) => ({
	id,
	parentId,
	name,
});
const OWN = [node('c1', 'Clients'), node('c2', 'North', 'c1')];
const ORG = [node('oc1', 'Network')];

function stores(own = OWN, org = ORG) {
	const vault = (id: string, role: string, orgId: string | null) =>
		({ id, role, orgId }) as VaultInfo;
	return {
		items: {
			vaults: [
				vault('v1', 'manage', null),
				vault('v2', 'write', 'o1'),
				vault('v3', 'read', 'o1'),
			],
			metas: new Map([['i', { collections: ['c2', 'gone'] }]]),
			orgMetas: new Map([['i', { collections: ['oc1'] }]]),
			shared: new Map([['s', {}]]),
		},
		data: {
			collectionNodes: (scope: DataScope) =>
				scope.kind === 'user' ? own : scope.orgId === 'o1' ? org : [],
		},
	};
}
const entry = (id: string, vaultId: string) =>
	({ id, vaultId }) as DecryptedItem;
const USER = {
	scope: { kind: 'user' },
	entries: [
		{ value: 'c1', label: 'Clients' },
		{ value: 'c2', label: 'Clients / North' },
	],
	assigned: ['c2', 'gone'],
	writable: true,
};
const NETWORK = {
	scope: { kind: 'org', orgId: 'o1' },
	entries: [{ value: 'oc1', label: 'Network' }],
	assigned: ['oc1'],
};

test('a private entry has the own collections only', () => {
	expect(groupsOf(entry('i', 'v1'), stores())).toEqual([USER]);
});

test("an org's collections change only with write right, the own ones always", () => {
	expect(groupsOf(entry('i', 'v2'), stores())).toEqual([
		USER,
		{ ...NETWORK, writable: true },
	]);
	expect(groupsOf(entry('i', 'v3'), stores())).toEqual([
		USER,
		{ ...NETWORK, writable: false },
	]);
	// Nothing assigned and nothing to change: not listed.
	expect(groupsOf(entry('other', 'v3'), stores([]))).toEqual([]);
});

test('an entry shared with me has none', () => {
	expect(groupsOf(entry('s', 'v9'), stores())).toEqual([]);
});
