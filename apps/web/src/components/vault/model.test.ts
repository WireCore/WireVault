import { expect, test } from 'vitest';
import type { ItemJs } from '@wirevault/core-wasm';
import { diffItems, folderOptions } from './model';

test('folderOptions stops at a folder cycle instead of recursing forever', () => {
	const options = folderOptions([
		{ id: 'a', parentId: 'b', name: 'A', revision: 1 },
		{ id: 'b', parentId: 'a', name: 'B', revision: 1 },
	]);
	expect(options.map((o) => o.label).sort()).toEqual(['A / B', 'B / A']);
});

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
