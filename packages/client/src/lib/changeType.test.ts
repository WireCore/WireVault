import { beforeEach, expect, test, vi } from 'vitest';
import type { FieldJs, ItemJs, SectionJs } from '@wirevault/core-wasm';

const crypto = vi.hoisted(() => ({ changeItemType: vi.fn() }));
vi.mock('../crypto/cryptoApi', () => ({ cryptoApi: crypto }));

import { changeType } from './changeType';

const field = (id: string, value: unknown, type = 'text'): FieldJs => ({
	id,
	type,
	role: null,
	label: null,
	value,
});
const section = (id: string, fields: FieldJs[]): SectionJs => ({
	id,
	label: null,
	fields,
});
const item = (type: string, ...sections: SectionJs[]): ItemJs => ({
	type,
	templateVersion: 1,
	title: 'Edge',
	sections,
});
beforeEach(() => crypto.changeItemType.mockReset());

test('fields the new type has no place for are cut and reported', async () => {
	const login = item(
		'login',
		section('main', [
			field('url', 'https://x.example', 'url'),
			field('on', false, 'boolean'),
			field('notes', 'n', 'multiline'),
		])
	);
	const main = section('main', [field('notes', 'n', 'multiline')]);
	crypto.changeItemType.mockResolvedValue(
		item(
			'note',
			main,
			section('other', [
				field('url-2', 'https://x.example', 'url'),
				field('on', false, 'boolean'),
			])
		)
	);
	const result = await changeType(login, { builtin: 'note' });
	expect(result.item).toEqual(item('note', main));
	// The item's own field, not the renamed copy; the untouched switch is none.
	expect(result.lost).toEqual([login.sections[0].fields[0]]);
});

test('nothing lost: the result stays as it is', async () => {
	const note = item('note', section('main', []));
	crypto.changeItemType.mockResolvedValue(note);
	expect(await changeType(note, { builtin: 'note' })).toEqual({
		item: note,
		lost: [],
	});
});

test("a template's own section `other` is not cut", async () => {
	const own = item('t:x', section('other', [field('a', 'v')]));
	crypto.changeItemType.mockResolvedValue(own);
	const template = {
		kind: 'template' as const,
		name: 'X',
		icon: 'key',
		version: 1,
		sections: [{ id: 'other', label: null, fields: [] }],
	};
	expect(await changeType(own, { templateId: 'x', template })).toEqual({
		item: own,
		lost: [],
	});
});
