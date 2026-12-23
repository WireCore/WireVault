import { expect, test } from 'vitest';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import { domainOf, findDuplicates, mergeDuplicates } from './duplicates';

const field = (
	id: string,
	type: string,
	value: unknown,
	extra: Partial<FieldJs> = {}
): FieldJs => ({ id, type, role: null, label: null, value, ...extra });
const user = (value: string) =>
	field('username', 'text', value, { role: 'username' });
const pass = (value: string) =>
	field('password', 'concealed', value, { role: 'password' });
const url = (value: string, id = 'url') => field(id, 'url', value);
const login = (title: string, fields: FieldJs[]): ItemJs => ({
	type: 'login',
	templateVersion: 1,
	title,
	sections: [{ id: 'main', label: null, fields }],
});
const entry = (id: string, item: ItemJs, vaultId = 'v1') => ({
	id,
	vaultId,
	item,
});

test('domainOf reads the registrable domain, also without a scheme; regex fields and non-URLs have none', () => {
	expect(domainOf(url('https://Login.Example.COM/path'))).toBe('example.com');
	expect(domainOf(url('www.example.co.uk:8443'))).toBe('example.co.uk');
	// Private suffixes count: two GitHub Pages sites are not one domain.
	expect(domainOf(url('https://a.github.io'))).toBe('a.github.io');
	expect(domainOf(url('http://10.0.0.1:8080/'))).toBe('10.0.0.1');
	expect(domainOf(url('intranet.'))).toBe('intranet');
	expect(domainOf(url('https://example.com', 'u'))).toBe('example.com');
	expect(
		domainOf(field('url', 'url', '^https://x\\.test/', { match: 'regex' }))
	).toBeNull();
	expect(domainOf(url(''))).toBeNull();
	expect(domainOf(url('http://'))).toBeNull();
	expect(domainOf(field('n', 'text', 'example.com'))).toBeNull();
});

test('duplicates: same domain and user name, or the same password, in the same vault only', () => {
	const groups = findDuplicates([
		entry('a', login('A', [user('Alice'), url('https://example.com')])),
		// Another host of the same site, the user name in other case.
		entry('b', login('B', [user(' alice '), url('login.example.com')])),
		// Same site, other user.
		entry('c', login('C', [user('bob'), url('https://example.com')])),
		// The same password as c.
		entry('d', login('D', [pass('s3cret')])),
		entry('e', login('E', [user('bob'), pass('s3cret')])),
		// The same as a, but in another vault.
		entry(
			'f',
			login('F', [user('alice'), url('https://example.com')]),
			'v2'
		),
		// No user name: a domain alone is no duplicate.
		entry('g', login('G', [url('https://example.com')])),
		entry('h', login('H', [url('https://example.com')])),
		// Empty passwords are no duplicates.
		entry('i', login('I', [pass('')])),
		entry('j', login('J', [pass('')])),
	]);
	expect(groups).toEqual([
		{ vaultId: 'v1', ids: ['a', 'b'], reasons: ['login'] },
		{ vaultId: 'v1', ids: ['d', 'e'], reasons: ['password'] },
	]);
});

test('duplicates chain: a matches b by login and b matches c by password, all three are one group', () => {
	const groups = findDuplicates([
		entry('a', login('A', [user('x'), url('a.test')])),
		entry('b', login('B', [user('x'), url('a.test'), pass('p')])),
		entry('c', login('C', [pass('p')])),
	]);
	expect(groups).toEqual([
		{ vaultId: 'v1', ids: ['a', 'b', 'c'], reasons: ['login', 'password'] },
	]);
});

test('10 000 items are grouped in well under a second', () => {
	const list = Array.from({ length: 10_000 }, (_, i) =>
		entry(
			`id${i}`,
			login(`T${i}`, [
				user(`user${i % 5000}`),
				url(`https://www.site${i % 5000}.example.com/login`),
				pass(`pw-${i}`),
			]),
			`v${i % 2}`
		)
	);
	const start = performance.now();
	const groups = findDuplicates(list);
	expect(performance.now() - start).toBeLessThan(1000);
	// i and i + 5000 share user and site, and i % 2 equals (i + 5000) % 2.
	expect(groups).toHaveLength(5000);
	expect(groups[0]).toEqual({
		vaultId: 'v0',
		ids: ['id0', 'id5000'],
		reasons: ['login'],
	});
});

let n = 0;
const newId = () => `new-${++n}`;
const labelOf = (_item: ItemJs, f: FieldJs) => f.label ?? `L:${f.id}`;
const sectionLabel = (title: string) => `From ${title}`;
const merge = (keeper: ItemJs, ...others: ItemJs[]) => {
	n = 0;
	return mergeDuplicates(keeper, others, { newId, labelOf, sectionLabel });
};
const values = (item: ItemJs) =>
	item.sections.flatMap((s) => s.fields.map((f) => [s.id, f.id, f.value]));

test('merge fills empty fields, adds missing fields, URLs and the TOTP, and keeps every differing value in a section of its own', () => {
	const keeper = login('Mail', [
		user('alice'),
		pass('old'),
		url('https://mail.example.com'),
		field('totp', 'totp', ''),
		field('notes', 'multiline', 'mine'),
	]);
	const other = login('Mail (2)', [
		user('alice'),
		pass('new'),
		// Same URL again, and a second one.
		url('https://mail.example.com'),
		url('https://webmail.example.com', 'u2'),
		field('totp', 'totp', 'otpauth://totp/x?secret=AAAA'),
		field('notes', 'multiline', 'theirs'),
		field('pin', 'concealed', '1234', { label: 'PIN' }),
	]);
	const { item, changes } = merge(keeper, other);
	expect(values(item)).toEqual([
		['main', 'username', 'alice'],
		['main', 'password', 'old'],
		['main', 'url', 'https://mail.example.com'],
		['main', 'totp', 'otpauth://totp/x?secret=AAAA'],
		['main', 'notes', 'mine'],
		['main', 'u2', 'https://webmail.example.com'],
		['main', 'pin', '1234'],
		['new-1', 'new-2', 'new'],
		['new-1', 'new-3', 'theirs'],
	]);
	expect(item.sections[1].label).toBe('From Mail (2)');
	// Copied fields carry their label: the template's would not fit. Kept
	// copies lose their role: the keeper's password stays the password.
	expect(item.sections[1].fields.map((f) => [f.label, f.role])).toEqual([
		['L:password', null],
		['L:notes', null],
	]);
	expect(
		item.sections
			.flatMap((s) => s.fields)
			.filter((f) => f.role === 'password')
	).toEqual([pass('old')]);
	expect(changes).toEqual([
		{ kind: 'kept', label: 'L:password', from: 0 },
		{ kind: 'added', label: 'L:u2', from: 0 },
		{ kind: 'filled', label: 'L:totp', from: 0 },
		{ kind: 'kept', label: 'L:notes', from: 0 },
		{ kind: 'added', label: 'PIN', from: 0 },
	]);
	// The keeper as passed is not changed.
	expect(keeper.sections).toHaveLength(1);
});

test('merge loses nothing: passkeys, custom sections, unknown types and other item types all arrive', () => {
	const passkey = { credentialId: 'abc', rpId: 'example.com' };
	const keeper = login('A', [user('a')]);
	const other: ItemJs = {
		type: 'card',
		templateVersion: 1,
		title: 'Card',
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					field('number', 'concealed', '4111'),
					field('pk', 'passkey', passkey),
					field('future', 'file', { blob: 1 }, { extra: true }),
					// A field id the keeper uses as a section id.
					field('s2', 'text', 'clash'),
				],
			},
			{
				id: 'env',
				label: 'Env',
				fields: [field('k', 'concealed', 'v', { label: 'KEY' })],
			},
		],
	};
	const keeper2: ItemJs = {
		...keeper,
		sections: [...keeper.sections, { id: 's2', label: 'S', fields: [] }],
	};
	const { item } = merge(keeper2, other);
	const all = item.sections.flatMap((s) => s.fields);
	expect(all.find((f) => f.type === 'passkey')?.value).toEqual(passkey);
	expect(all.find((f) => f.type === 'file')).toMatchObject({
		value: { blob: 1 },
		extra: true,
	});
	expect(all.find((f) => f.value === 'clash')?.id).not.toBe('s2');
	expect(all.find((f) => f.value === 'v')).toMatchObject({ label: 'KEY' });
	expect(all.find((f) => f.value === '4111')?.label).toBe('L:number');
	// A role the keeper lacks comes along.
	const { item: withPassword } = merge(
		login('N', []),
		login('P', [pass('x')])
	);
	expect(withPassword.sections[0].fields).toMatchObject([
		{ role: 'password', value: 'x' },
	]);
	// Every value of the other item is somewhere in the result.
	for (const f of other.sections.flatMap((s) => s.fields))
		expect(
			all.some((g) => JSON.stringify(g.value) === JSON.stringify(f.value))
		).toBe(true);
	// Ids stay unique across sections and fields.
	const ids = [...item.sections.map((s) => s.id), ...all.map((f) => f.id)];
	expect(new Set(ids).size).toBe(ids.length);
});

test('merging the same item twice adds nothing; several items each get their own section', () => {
	const keeper = login('A', [user('a'), pass('1')]);
	expect(merge(keeper, keeper)).toEqual({ item: keeper, changes: [] });
	const { item, changes } = merge(
		keeper,
		login('B', [pass('2')]),
		login('C', [pass('3')])
	);
	expect(item.sections.map((s) => s.label)).toEqual([
		null,
		'From B',
		'From C',
	]);
	expect(changes.map((c) => c.from)).toEqual([0, 1]);
});
