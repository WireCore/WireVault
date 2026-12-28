import type { DecryptedItem, Meta } from '@wirevault/client/stores/items';
import { describe, expect, it } from 'vitest';
import {
	currentScope,
	initials,
	inScope,
	passwordOf,
	scopeChoices,
	scopeName,
	search,
	searchIndex,
	searchTypes,
	sections,
	type Lists,
} from './vaultList';

const field = (
	id: string,
	type: string,
	value: unknown,
	role: string | null = null
) => ({
	id,
	type,
	role,
	label: null,
	value,
});

export function entry(
	id: string,
	title: string,
	type = 'login',
	fields: ReturnType<typeof field>[] = [],
	vaultId = 'v1'
): DecryptedItem {
	return {
		id,
		vaultId,
		revision: 1,
		deletedAt: null,
		updatedAt: '2026-12-01T00:00:00Z',
		item: {
			type,
			title,
			sections: [{ id: 'main', label: null, fields }],
		} as unknown as DecryptedItem['item'],
	};
}

const meta = (patch: Partial<Meta>): Meta => ({
	folderId: null,
	tags: [],
	favorite: false,
	lastUsedAt: null,
	collections: [],
	...patch,
});

function lists(): Lists {
	const items = [
		entry('1', 'GitHub', 'login', [
			field('username', 'text', 'jona@nordlicht.example', 'username'),
			field('password', 'concealed', 'Kran-7Lotse', 'password'),
			field('url', 'url', 'https://github.com'),
		]),
		entry('2', 'Grafana', 'login', [
			field('username', 'text', 'admin', 'username'),
		]),
		entry('3', 'web-01 Deploy', 'sshKey', [], 'v2'),
		entry('4', 'Firmenkarte', 'card', [
			field('number', 'concealed', '4111 1111 1111 4417'),
		]),
		entry('5', 'Café Nord', 'note', [field('notes', 'multiline', 'git')]),
		{
			...entry('6', 'Gelöscht', 'login'),
			deletedAt: '2026-12-02T00:00:00Z',
		},
		entry('7', 'Nextcloud', 'login', [], 'foreign'),
	];
	const node = (id: string, parentId: string | null, name: string) => ({
		id,
		parentId,
		name,
	});
	return {
		vaults: [
			// The same folder id in two vaults.
			{
				id: 'v2',
				name: 'Infrastruktur',
				folders: [node('top', null, 'Server')],
			},
			{
				id: 'v1',
				name: 'Privat',
				folders: [
					node('child', 'top', 'Arbeit'),
					node('top', null, 'Zuhause'),
					node('attic', null, 'Archiv'),
				],
			},
		] as Lists['vaults'],
		items: new Map(items.map((e) => [e.id, e])),
		metas: new Map([
			['1', meta({ lastUsedAt: '2026-12-20T10:00:00Z', tags: ['dev'] })],
			['2', meta({ lastUsedAt: '2026-12-21T10:00:00Z', favorite: true })],
			['4', meta({ collections: ['north', 'clients'] })],
			// An old personal folder: not shown any more.
			['5', meta({ folderId: 'child' })],
		]),
		orgMetas: new Map([
			['3', { folderId: 'top', collections: ['ops'] }],
			['4', { folderId: 'child', collections: [] }],
			['5', { folderId: 'top', collections: [] }],
			['2', { folderId: 'gone', collections: ['north'] }],
		]),
		collections: [
			{
				orgId: null,
				name: null,
				nodes: [
					node('clients', null, 'Kunden'),
					node('north', 'clients', 'Nord'),
				],
			},
			{
				orgId: 'o1',
				name: 'Nordlicht',
				nodes: [node('ops', null, 'Betrieb')],
			},
		],
		shared: new Map([['7', {} as never]]),
	};
}

const titles = (list: DecryptedItem[]) => list.map((e) => e.item.title);

describe('scopes', () => {
	it('show live items of the scope only', () => {
		const l = lists();
		expect(titles(inScope(l, { kind: 'all' }))).not.toContain('Gelöscht');
		expect(inScope(l, { kind: 'all' })).toHaveLength(6);
		expect(titles(inScope(l, { kind: 'favorites' }))).toEqual(['Grafana']);
		expect(titles(inScope(l, { kind: 'shared' }))).toEqual(['Nextcloud']);
		expect(titles(inScope(l, { kind: 'vault', id: 'v2' }))).toEqual([
			'web-01 Deploy',
		]);
	});

	it('show a folder of one vault and a collection with their sublevels', () => {
		const l = lists();
		const folder = (vaultId: string, id: string) =>
			titles(inScope(l, { kind: 'folder', vaultId, id })).sort();
		expect(folder('v1', 'top')).toEqual(['Café Nord', 'Firmenkarte']);
		expect(folder('v1', 'child')).toEqual(['Firmenkarte']);
		expect(folder('v2', 'top')).toEqual(['web-01 Deploy']);
		const collection = (id: string) =>
			titles(inScope(l, { kind: 'collection', id }));
		expect(collection('clients')).toEqual(['Firmenkarte']);
		// Only by the own meta: the id in an org meta counts for nothing.
		expect(collection('north')).toEqual(['Firmenkarte']);
		expect(collection('ops')).toEqual(['web-01 Deploy']);
	});

	it('count every choice of the switch sheet, folders below their vault', () => {
		const c = scopeChoices(lists());
		expect([c.all, c.favorites, c.shared]).toEqual([6, 1, 1]);
		expect(c.vaults.map((v) => [v.path, v.level, v.count])).toEqual([
			['Infrastruktur', 0, 1],
			['Infrastruktur / Server', 1, 1],
			['Privat', 0, 4],
			['Privat / Archiv', 1, 0],
			['Privat / Zuhause', 1, 2],
			['Privat / Zuhause / Arbeit', 2, 1],
		]);
		expect(c.vaults[5]).toMatchObject({
			name: 'Arbeit',
			scope: { kind: 'folder', vaultId: 'v1', id: 'child' },
		});
		// In both levels of a collection: once in the upper one.
		expect(
			c.collections.map((g) => [
				g.name,
				g.rows.map((r) => [r.path, r.level, r.count]),
			])
		).toEqual([
			[
				null,
				[
					['Kunden', 0, 1],
					['Kunden / Nord', 1, 1],
				],
			],
			['Nordlicht', [['Betrieb', 0, 1]]],
		]);
	});

	it('fall back when their target is gone: a folder to its vault, the rest to all', () => {
		const l = lists();
		const folder = { kind: 'folder', vaultId: 'v1', id: 'child' } as const;
		expect(currentScope(l, folder)).toEqual(folder);
		// Of another vault: gone here.
		expect(currentScope(l, { ...folder, vaultId: 'v2' })).toEqual({
			kind: 'vault',
			id: 'v2',
		});
		const all = { kind: 'all' };
		expect(currentScope(l, { ...folder, vaultId: 'gone' })).toEqual(all);
		expect(currentScope(l, { kind: 'vault', id: 'gone' })).toEqual(all);
		expect(currentScope(l, { kind: 'collection', id: 'gone' })).toEqual(
			all
		);
		expect(currentScope(l, { kind: 'collection', id: 'ops' })).toEqual({
			kind: 'collection',
			id: 'ops',
		});
		expect(currentScope(l, { kind: 'favorites' })).toEqual({
			kind: 'favorites',
		});
	});

	it('name vaults, folders and collections, nothing for a gone one', () => {
		const l = lists();
		expect(scopeName(l, { kind: 'vault', id: 'v2' })).toBe('Infrastruktur');
		expect(scopeName(l, { kind: 'folder', vaultId: 'v1', id: 'top' })).toBe(
			'Zuhause'
		);
		expect(scopeName(l, { kind: 'folder', vaultId: 'v2', id: 'top' })).toBe(
			'Server'
		);
		expect(scopeName(l, { kind: 'collection', id: 'ops' })).toBe('Betrieb');
		expect(scopeName(l, { kind: 'vault', id: 'gone' })).toBeNull();
		expect(scopeName(l, { kind: 'all' })).toBeNull();
	});
});

describe('sections', () => {
	it('put the last used first, newest on top, and the rest by title', () => {
		const l = lists();
		const { recent, rest } = sections(inScope(l, { kind: 'all' }), l.metas);
		expect(titles(recent)).toEqual(['Grafana', 'GitHub']);
		expect(titles(rest)).toEqual([
			'Café Nord',
			'Firmenkarte',
			'Nextcloud',
			'web-01 Deploy',
		]);
	});

	it('keep at most three recent items', () => {
		const items = ['a', 'b', 'c', 'd'].map((id) => entry(id, id));
		const metas = new Map(
			items.map((e, i) => [
				e.id,
				meta({ lastUsedAt: `2026-12-0${i + 1}T00:00:00Z` }),
			])
		);
		const { recent, rest } = sections(items, metas);
		expect(titles(recent)).toEqual(['d', 'c', 'b']);
		expect(titles(rest)).toEqual(['a']);
	});
});

describe('search', () => {
	it('finds title, username, website, tags, folder and collections, folded', () => {
		const index = searchIndex(lists());
		const hits = (q: string) => titles(search(index, q, null));
		// Notes are not searched.
		expect(hits('git')).toEqual(['GitHub']);
		expect(hits('NORDLICHT')).toEqual(['GitHub']);
		expect(hits('github.com')).toEqual(['GitHub']);
		expect(hits('dev')).toEqual(['GitHub']);
		expect(hits('zuhause')).toEqual(['Café Nord']);
		// The folder of its own vault, not the one with the same id.
		expect(hits('server')).toEqual(['web-01 Deploy']);
		expect(hits('KUNDEN')).toEqual(['Firmenkarte']);
		expect(hits('betrieb')).toEqual(['web-01 Deploy']);
		expect(hits('cafe')).toEqual(['Café Nord']);
		expect(hits('  ')).toHaveLength(6);
		expect(hits('telefonanlage')).toEqual([]);
	});

	it('never looks at concealed values', () => {
		const index = searchIndex(lists());
		expect(search(index, 'Kran-7', null)).toEqual([]);
		expect(search(index, '4417', null)).toEqual([]);
	});

	it('filters by type and offers the types the vault has', () => {
		const index = searchIndex(lists());
		expect(titles(search(index, '', 'login'))).toEqual([
			'GitHub',
			'Grafana',
			'Nextcloud',
		]);
		expect(searchTypes(index)).toEqual(['login', 'note', 'card', 'sshKey']);
	});
});

it('builds tile letters from words or camel case', () => {
	expect(initials('GitHub')).toBe('GH');
	expect(initials('Grafana')).toBe('GR');
	expect(initials('Hafenkontor Nextcloud')).toBe('HN');
	expect(initials('')).toBe('');
});

it('finds the password a search hit copies', () => {
	const l = lists();
	expect(passwordOf(l.items.get('1')!)).toBe('Kran-7Lotse');
	expect(passwordOf(l.items.get('4')!)).toBe('');
});
