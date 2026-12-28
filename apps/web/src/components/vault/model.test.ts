import { expect, test } from 'vitest';
import type { ItemJs } from '@wirevault/core-wasm';
import { countIn, diffItems } from './model';

const doc = (
	fields: {
		id: string;
		type?: string;
		label?: string | null;
		value?: unknown;
	}[],
	section = 'main'
): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title: 'T',
	sections: [
		{
			id: section,
			label: null,
			fields: fields.map((f) => ({
				type: 'text',
				role: null,
				label: null,
				value: '',
				...f,
			})),
		},
	],
});

test('diffItems lists every field; same ones are marked unchanged', () => {
	const a = doc([{ id: 'u', value: 'x' }]);
	const diffs = diffItems(a, doc([{ id: 'u', value: 'x' }]));
	expect(diffs.map((d) => [d.id, d.kind])).toEqual([
		['title', 'same'],
		['u', 'same'],
	]);
});

test('diffItems sees a changed label, type or section, not only a changed value', () => {
	const base = doc([{ id: 'u', value: 'x', label: 'User' }]);
	const kinds = (other: ItemJs) => {
		const d = diffItems(base, other).find((x) => x.id === 'u')!;
		return [d.kind, d.parts];
	};
	expect(kinds(doc([{ id: 'u', value: 'x', label: 'Login' }]))).toEqual([
		'changed',
		['label'],
	]);
	expect(
		kinds(doc([{ id: 'u', value: 'x', label: 'User', type: 'email' }]))
	).toEqual(['changed', ['type']]);
	expect(
		kinds(doc([{ id: 'u', value: 'x', label: 'User' }], 'other'))
	).toEqual(['changed', ['section']]);
	expect(kinds(doc([{ id: 'u', value: 'y', label: 'User' }]))).toEqual([
		'changed',
		['value'],
	]);
});

test('entries are counted per node with its sublevels, each once, unknown and circular ones without harm', () => {
	const node = (id: string, parentId: string | null) => ({
		id,
		parentId,
		name: id,
	});
	const nodes = [
		node('a', null),
		node('b', 'a'),
		node('c', 'b'),
		node('lost', 'gone'),
		node('x', 'y'),
		node('y', 'x'),
	];
	const counts = countIn(nodes, [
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
