import { expect, test } from 'vitest';
import {
	countIn,
	pathOf,
	placesPerVault,
	pathOptions,
	subtree,
	toTree,
} from './tree';

const node = (id: string, parentId: string | null, name = id) => ({
	id,
	parentId,
	name,
});
const nodes = [
	node('fw', 'net', 'Firewalls'),
	node('net', null, 'Netzwerk'),
	node('lab', 'fw', 'Labor'),
	node('web', null, 'Web'),
	// Its parent is gone: it counts as top level.
	node('lost', 'gone', 'Ablage'),
];
const circle = [
	node('a', 'c', 'A'),
	node('b', 'a', 'B'),
	node('c', 'b', 'C'),
	node('self', 'self', 'Self'),
	node('top', null, 'Top'),
];

test('subtree holds the node and every level below it, a parent before its children', () => {
	expect([...subtree('net', nodes)]).toEqual(['net', 'fw', 'lab']);
	expect([...subtree('web', nodes)]).toEqual(['web']);
	expect([...subtree('a', circle)]).toEqual(['a', 'b', 'c']);
	expect([...subtree('self', circle)]).toEqual(['self']);
});

test('pathOf goes from the top to the node; a missing parent or a circle ends it', () => {
	const path = (id: string, of = nodes) => pathOf(id, of).map((n) => n.id);
	expect(path('lab')).toEqual(['net', 'fw', 'lab']);
	expect(path('lost')).toEqual(['lost']);
	expect(path('unknown')).toEqual([]);
	expect(path('a', circle)).toEqual(['b', 'c', 'a']);
	expect(path('self', circle)).toEqual(['self']);
});

test('pathOptions are sorted paths, without `skip` and its sublevels', () => {
	expect(pathOptions(nodes)).toEqual([
		{ value: 'lost', label: 'Ablage' },
		{ value: 'net', label: 'Netzwerk' },
		{ value: 'fw', label: 'Netzwerk / Firewalls' },
		{ value: 'lab', label: 'Netzwerk / Firewalls / Labor' },
		{ value: 'web', label: 'Web' },
	]);
	expect(pathOptions(nodes, 'fw').map((o) => o.value)).toEqual([
		'lost',
		'net',
		'web',
	]);
	expect(pathOptions(circle)).toHaveLength(5);
	expect(pathOptions(circle, 'b').map((o) => o.value)).toEqual([
		'self',
		'top',
	]);
});

test('toTree shows every node exactly once, those of a circle too', () => {
	type Shape = { id: string; children: Shape[] };
	const shape = (list: Shape[]): unknown[] =>
		list.map((n) => (n.children.length ? [n.id, shape(n.children)] : n.id));
	expect(shape(toTree(nodes))).toEqual([
		'lost',
		['net', [['fw', ['lab']]]],
		'web',
	]);
	expect(shape(toTree(circle))).toEqual([
		'top',
		['a', [['b', ['c']]]],
		'self',
	]);
	expect(toTree([])).toEqual([]);
});

test('entries are counted per node with its sublevels, each once, unknown and circular ones without harm', () => {
	const tree = [
		node('a', null),
		node('b', 'a'),
		node('c', 'b'),
		node('lost', 'gone'),
		node('x', 'y'),
		node('y', 'x'),
	];
	const counts = countIn(tree, [
		['c'],
		['a', 'c'],
		['b'],
		['lost'],
		['deleted'],
		[],
		['x'],
	]);
	expect(Object.fromEntries(counts)).toEqual({
		a: 3,
		b: 3,
		c: 2,
		lost: 1,
		x: 1,
	});
});

test('places are grouped per vault, an entry without a folder with none', () => {
	const entry = (id: string, vaultId: string) => ({ id, vaultId });
	expect(
		placesPerVault(
			[entry('1', 'v1'), entry('2', 'v2'), entry('3', 'v1')],
			new Map([
				['1', { folderId: 'a' }],
				['2', { folderId: null }],
			])
		)
	).toEqual(
		new Map([
			['v1', [['a'], []]],
			['v2', [[]]],
		])
	);
});
