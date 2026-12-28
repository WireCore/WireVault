import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';
import type { TemplateDefJs } from '../pkg/core.js';

const {
	aadItemOrgMeta,
	changeItemType,
	dataRecordToJson,
	initSync,
	missingRequired,
	newItem,
	newItemFromTemplate,
	newSymmetricKey,
	openDataRecord,
	openItem,
	openItemOrgMeta,
	parseDataRecord,
	reconcileItem,
	resealItemOrgMeta,
	sealDataRecord,
	sealItem,
	sealItemOrgMeta,
} = wasm;

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

const field = (id: string, type: string, label: string, extra = {}) => ({
	id,
	type,
	label,
	role: null,
	required: false,
	default: null,
	options: null,
	...extra,
});

const template = (version: number, fields: object[]): TemplateDefJs => ({
	kind: 'template',
	name: 'Router',
	icon: 'server',
	version,
	sections: [
		{ id: 'main', label: null, fields } as TemplateDefJs['sections'][0],
	],
});

test('data records parse, keep unknown keys and validate', () => {
	const json = JSON.stringify({
		...template(3, [field('f1', 'text', 'Host', { required: true })]),
		later: 1,
	});
	const record = parseDataRecord(json);
	expect(record).toMatchObject({ kind: 'template', version: 3, later: 1 });
	expect(JSON.parse(dataRecordToJson(record))).toEqual(JSON.parse(json));
	expect(parseDataRecord('{"kind":"collection","name":"Kunde"}')).toEqual({
		kind: 'collection',
		name: 'Kunde',
	});
	expect(() => parseDataRecord('{"kind":"passkey","name":"x"}')).toThrow(
		'ITEM_INVALID'
	);
	expect(() =>
		dataRecordToJson({ ...template(1, []), icon: 'Server!' })
	).toThrow('ITEM_INVALID');
});

test('reconcileItem adds new template fields and keeps the old ones', () => {
	const v1 = template(1, [field('a', 'text', 'A'), field('b', 'text', 'B')]);
	const item = newItemFromTemplate('t1', v1);
	expect(item.type).toBe('t:t1');
	item.sections[0].fields[0].value = 'kept';
	const v2 = template(2, [
		field('a', 'text', 'A neu'),
		field('n', 'text', 'N', { default: 'd', required: true }),
	]);
	const r = reconcileItem(item, v2);
	expect(r.templateVersion).toBe(2);
	expect(r.sections[0].fields.map((f) => [f.id, f.label, f.value])).toEqual([
		['a', 'A neu', 'kept'],
		['n', 'N', 'd'],
		['b', 'B', ''],
	]);
	expect(missingRequired({ ...r, sections: [] }, v2)).toEqual(['n']);
	// A collection is no template.
	expect(() =>
		reconcileItem(item, { kind: 'collection', name: 'x' } as never)
	).toThrow('ITEM_INVALID');
});

test('changeItemType takes a built-in type or a template', () => {
	const login = newItem('login');
	login.sections[0].fields[0].value = 'admin';
	login.sections[0].fields[1].value = 'secret';
	const t = template(1, [
		field('b', 'text', 'Benutzer', { role: 'username' }),
	]);
	const custom = changeItemType(login, { templateId: 't9', template: t });
	expect(custom.type).toBe('t:t9');
	expect(custom.sections[0].fields[0].value).toBe('admin');
	expect(custom.sections[1].id).toBe('other');
	const back = changeItemType(custom, { builtin: 'login' });
	expect(back.type).toBe('login');
	expect(back.sections[0].fields[0].value).toBe('admin');
	expect(() => changeItemType(login, { builtin: 'nope' })).toThrow(
		'ITEM_INVALID'
	);
});

test('JS templates are validated like stored ones', () => {
	const item = newItem('login');
	const bad = { ...template(1, []), icon: 'Server!' };
	expect(() => newItemFromTemplate('t', bad)).toThrow('ITEM_INVALID');
	expect(() => reconcileItem(item, bad)).toThrow('ITEM_INVALID');
	expect(() => missingRequired(item, bad)).toThrow('ITEM_INVALID');
	expect(() =>
		changeItemType(item, { templateId: 't', template: bad })
	).toThrow('ITEM_INVALID');
	const long = template(1, [
		field('a', 'text', 'A', { default: 'x'.repeat(65_537) }),
	]);
	expect(() => newItemFromTemplate('t', long)).toThrow('ITEM_TOO_LARGE');
});

test('item org meta seals and opens with the item key handle only', () => {
	const vector = (
		JSON.parse(
			readFileSync(
				new URL(
					'../../../crates/core/tests/vectors/item-org-meta.json',
					import.meta.url
				),
				'utf8'
			)
		) as {
			item_org_meta_aad: {
				item_id: string;
				item_key_version: number;
				hex: string;
			};
		}
	).item_org_meta_aad;
	expect(
		Buffer.from(
			aadItemOrgMeta(vector.item_id, vector.item_key_version)
		).toString('hex')
	).toBe(vector.hex);

	const key = newSymmetricKey();
	const meta = { collections: ['c1', 'c2'] };
	const env = sealItemOrgMeta(key, 'i1', 2, meta);
	expect(openItemOrgMeta(key, env, 'i1', 2)).toEqual(meta);
	expect(() => openItemOrgMeta(key, env, 'i2', 2)).toThrow('DECRYPT_FAILED');
	expect(() => openItemOrgMeta(key, env, 'i1', 3)).toThrow('DECRYPT_FAILED');
	expect(() => openItemOrgMeta(newSymmetricKey(), env, 'i1', 2)).toThrow(
		'DECRYPT_FAILED'
	);
	// An item blob under the same key is no org meta.
	const blob = sealItem(key, 'i1', 2, newItem('note'));
	expect(() => openItemOrgMeta(key, blob, 'i1', 2)).toThrow('DECRYPT_FAILED');
	expect(() => sealItemOrgMeta(999999, 'i1', 2, meta)).toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
});

test('item org meta reseals to a new item key inside wasm', () => {
	const [oldKey, newKey] = [newSymmetricKey(), newSymmetricKey()];
	const meta = { collections: ['c1'] };
	const env = sealItemOrgMeta(oldKey, 'i1', 1, meta);
	const moved = resealItemOrgMeta(oldKey, newKey, env, 'i1', 1, 2);
	expect(openItemOrgMeta(newKey, moved, 'i1', 2)).toEqual(meta);
	expect(() => openItemOrgMeta(newKey, moved, 'i1', 1)).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() => resealItemOrgMeta(newKey, oldKey, env, 'i1', 1, 2)).toThrow(
		'DECRYPT_FAILED'
	);
	expect(() => resealItemOrgMeta(oldKey, 999999, env, 'i1', 1, 2)).toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
});

test('data records seal like items and validate both ways', () => {
	const key = newSymmetricKey();
	const record = { kind: 'collection' as const, name: 'Kunde', later: 1 };
	const env = sealDataRecord(key, 'r1', 1, record);
	expect(openDataRecord(key, env, 'r1', 1, 1)).toEqual(record);
	expect(() => openDataRecord(key, env, 'r2', 1, 1)).toThrow(
		'DECRYPT_FAILED'
	);
	// Same blob AAD as items: an item blob opens, but is no record.
	expect(() =>
		openDataRecord(key, sealItem(key, 'r1', 1, newItem('note')), 'r1', 1, 1)
	).toThrow('ITEM_INVALID');
	expect(() => openItem(key, env, 'r1', 1, 1)).toThrow('ITEM_INVALID');
	expect(() => sealDataRecord(key, 'r1', 1, { ...record, name: '' })).toThrow(
		'ITEM_INVALID'
	);
	const t = template(2, [field('f1', 'text', 'Host')]);
	expect(
		openDataRecord(key, sealDataRecord(key, 'r3', 4, t), 'r3', 4, 1)
	).toEqual(t);
});
