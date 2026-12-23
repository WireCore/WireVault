import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, expect, test } from 'vitest';
import { initSync, type FieldJs } from '@wirevault/core-wasm';
import type { DecryptedItem, Meta } from '@wirevault/client/stores/items';
import { extras } from '../utils/extras';
import { forSlots, walletCandidates, walletValues } from '../utils/wallet';

// The background's cards and addresses (global constraints, "Karten und
// Adressen im Autofill"; Review Focus 4), with the real core's matching.
beforeAll(() => {
	initSync({
		module: readFileSync(
			fileURLToPath(
				import.meta.resolve('@wirevault/core-wasm/core_bg.wasm')
			)
		),
	});
});

const check = {
	urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
		extras.urlMatches(...args),
	isHttpDowngrade: async (value: string, page: string) =>
		extras.isHttpDowngrade(value, page),
};

const field = (id: string, value: unknown): FieldJs => ({
	id,
	type: 'text',
	role: null,
	label: null,
	value,
});
const entry = (
	id: string,
	type: string,
	fields: FieldJs[],
	extra: Partial<DecryptedItem> = {}
): DecryptedItem => ({
	id,
	vaultId: 'v1',
	revision: 1,
	deletedAt: null,
	updatedAt: '2026-12-12T00:00:00Z',
	item: {
		type,
		templateVersion: 1,
		title: `Title ${id}`,
		sections: [{ id: 'main', label: null, fields }],
	},
	...extra,
});
const card = (id: string, number: string) =>
	entry(id, 'card', [
		field('cardholder', 'Ann Example'),
		field('number', number),
		field('expiry', '2027-03'),
		field('cvv', '123'),
		field('pin', '9999'),
	]);
const items = new Map(
	[
		card('visa', '4111 1111 1111 1111'),
		card('master', '5500000000000004'),
		card('trashed', '4000000000000002'),
		entry('home', 'identity', [
			field('firstName', 'Ann'),
			field('lastName', 'Example'),
			field('email', 'ann@example.test'),
			field('phone', '+49 30 123'),
			field('company', 'WireCore'),
			field('address', {
				street: 'Hauptstraße 1\nHinterhaus',
				city: 'Berlin',
				postalCode: '10115',
				region: 'Berlin',
				country: 'Deutschland',
			}),
		]),
		entry('login', 'login', [field('username', 'ann')]),
	].map((e) => [e.id, e])
);
items.get('trashed')!.deletedAt = '2026-12-01T00:00:00Z';
const used = (at: string | null): Meta => ({
	folderId: null,
	tags: [],
	favorite: false,
	lastUsedAt: at,
	collections: [],
});
const metas = new Map([
	['master', used('2026-12-20T10:00:00Z')],
	['visa', used('2026-12-01T10:00:00Z')],
]);

const SHOP = 'https://shop.test/checkout';

test('cards and addresses are not bound to a site: all of the type, the last used first, never the number', async () => {
	const cards = await walletCandidates(
		items.values(),
		metas,
		'card',
		[SHOP],
		check
	);
	expect(cards).toEqual([
		{
			id: 'master',
			title: 'Title master',
			user: '•••• 0004',
			downgrade: false,
		},
		{
			id: 'visa',
			title: 'Title visa',
			user: '•••• 1111',
			downgrade: false,
		},
	]);
	expect(
		await walletCandidates(
			items.values(),
			new Map(),
			'address',
			['https://other.test/'],
			check
		)
	).toEqual([
		{
			id: 'home',
			title: 'Title home',
			user: 'Ann Example',
			downgrade: false,
		},
	]);
});

test('a card never on http and never into a foreign frame; an address on http only after a question', async () => {
	const list = (kind: 'card' | 'address', ...pages: string[]) =>
		walletCandidates(items.values(), metas, kind, pages, check);
	expect(await list('card', 'http://shop.test/checkout')).toEqual([]);
	// An https frame of the shop on an http page.
	expect(
		await list('card', 'https://pay.shop.test/f', 'http://shop.test/')
	).toEqual([]);
	// A foreign frame, https or not.
	expect(await list('card', 'https://ads.test/f', SHOP)).toEqual([]);
	expect(await list('address', 'https://ads.test/f', SHOP)).toEqual([]);
	// No pages (a sandboxed frame, no tab).
	expect(await list('card')).toEqual([]);
	// A frame of the shop's own site.
	expect((await list('card', 'https://pay.shop.test/f', SHOP)).length).toBe(
		2
	);
	expect(await list('address', 'http://shop.test/checkout')).toMatchObject([
		{ id: 'home', downgrade: 'http' },
	]);

	const values = (kind: 'card' | 'address', id: string, ...pages: string[]) =>
		walletValues(items, metas, kind, id, pages, check);
	expect(await values('card', 'visa', 'http://shop.test/checkout')).toBe(
		null
	);
	expect(await values('card', 'visa', 'https://ads.test/f', SHOP)).toBe(null);
	expect(await values('address', 'home', 'https://ads.test/f', SHOP)).toBe(
		null
	);
});

test('filling gives the entry of the asked type only, never one picked by a forged id', async () => {
	const values = (kind: 'card' | 'address', id: unknown) =>
		walletValues(items, metas, kind, id, [SHOP], check);
	expect(await values('card', 'visa')).toEqual({
		ccName: 'Ann Example',
		ccNumber: '4111 1111 1111 1111',
		ccExp: '2027-03',
		ccCsc: '123',
	});
	expect(await values('address', 'home')).toEqual({
		name: 'Ann Example',
		givenName: 'Ann',
		familyName: 'Example',
		organization: 'WireCore',
		email: 'ann@example.test',
		tel: '+49 30 123',
		street: 'Hauptstraße 1\nHinterhaus',
		postalCode: '10115',
		city: 'Berlin',
		region: 'Berlin',
		country: 'Deutschland',
	});
	// A login, an address asked for as a card, a trashed card, unknown ids.
	for (const [kind, id] of [
		['card', 'login'],
		['card', 'home'],
		['address', 'visa'],
		['card', 'trashed'],
		['card', 'nope'],
		['card', 42],
	] as const)
		expect(await values(kind, id), `${kind} ${id}`).toBe(null);
});

test("the fill reply carries only what the form's slots take", async () => {
	const card = (await walletValues(
		items,
		metas,
		'card',
		'visa',
		[SHOP],
		check
	))!;
	// A form with only a holder field gets no number and no check code.
	expect(forSlots(card, ['ccName'])).toEqual({ ccName: 'Ann Example' });
	expect(forSlots(card, ['ccNumber', 'ccExpMonth', 'ccExpYear'])).toEqual({
		ccNumber: '4111 1111 1111 1111',
		ccExp: '2027-03',
	});
	const home = (await walletValues(
		items,
		metas,
		'address',
		'home',
		[SHOP],
		check
	))!;
	expect(forSlots(home, ['line1', 'line2', 'email'])).toEqual({
		street: 'Hauptstraße 1\nHinterhaus',
		email: 'ann@example.test',
	});
	// Nothing named, or not a list: nothing.
	for (const slots of [undefined, 'ccNumber', {}, [], [42, null]])
		expect(forSlots(card, slots)).toEqual({});
});
