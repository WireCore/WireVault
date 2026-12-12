import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { initSync, type FieldJs } from '@wirevault/core-wasm';
import type { DecryptedItem } from '@wirevault/client/stores/items';
import {
	candidates,
	fillValues,
	forget,
	pagesOf,
	preferUser,
	recall,
	remember,
} from '../utils/candidates';
import { extras } from '../utils/extras';

// The real core and the real Public Suffix List (`tldts`), as in the
// background.
beforeAll(() => {
	initSync({
		module: readFileSync(
			fileURLToPath(
				import.meta.resolve('@wirevault/core-wasm/core_bg.wasm')
			)
		),
	});
});
afterEach(() => vi.useRealTimers());

const check = {
	urlMatches: async (...args: Parameters<typeof extras.urlMatches>) =>
		extras.urlMatches(...args),
	isHttpDowngrade: async (value: string, page: string) =>
		extras.isHttpDowngrade(value, page),
};

const url = (value: string, match?: FieldJs['match']): FieldJs => ({
	id: crypto.randomUUID(),
	type: 'url',
	role: null,
	label: null,
	value,
	...(match ? { match } : {}),
});

const entry = (
	id: string,
	urls: FieldJs[],
	extra: Partial<DecryptedItem> = {},
	type = 'login'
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
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					{
						id: 'username',
						type: 'text',
						role: 'username',
						label: null,
						value: `${id}@user.test`,
					},
					{
						id: 'password',
						type: 'password',
						role: 'password',
						label: null,
						value: `secret-${id}`,
					},
					{
						id: 'totp',
						type: 'totp',
						role: null,
						label: null,
						value: 'JBSWY3DPEHPK3PXP',
					},
					...urls,
				],
			},
		],
	},
	...extra,
});

const items = [
	entry('bank', [url('https://bank.example')]),
	entry('example', [url('example.com')]),
	entry('exampletest', [url('https://example.test')]),
	entry('ghA', [url('https://a.github.io')]),
	entry('uk', [url('https://foo.co.uk')]),
	entry('ads', [url('https://ads.test')]),
	entry('plain', [url('http://plain.test')]),
	entry('intranet', [url('^https://intranet\\.test/app/.*$', 'regex')]),
	entry('shop', [
		url('https://shop.test'),
		url('https://checkout.shop.test', 'never'),
	]),
	entry('trashed', [url('https://bank.example')], {
		deletedAt: '2026-12-01T00:00:00Z',
	}),
	entry('note', [url('https://bank.example')], {}, 'note'),
];

const ids = async (...pages: string[]) =>
	(await candidates(items, pages, check)).map((c) => c.id);

test('only entries of the same site; lookalikes and other sites under a public suffix get nothing', async () => {
	// Not the trashed login, not the note.
	expect(await ids('https://bank.example/login')).toEqual(['bank']);
	expect(await ids('https://www.bank.example/')).toEqual(['bank']);
	for (const phishing of [
		'https://bank.example.evil.test/login',
		'https://bank-example.test/login',
		// Cyrillic "а" (U+0430): another host after punycode.
		'https://bаnk.example/login',
		'https://bankexample.test/',
		'https://example.com.evil.test/',
		'https://exаmple.com/',
	])
		expect(await ids(phishing), phishing).toEqual([]);
	expect(await ids('https://a.github.io/x')).toEqual(['ghA']);
	expect(await ids('https://b.github.io/x')).toEqual([]);
	expect(await ids('https://foo.co.uk/')).toEqual(['uk']);
	expect(await ids('https://bar.co.uk/')).toEqual([]);
	expect(await ids('https://sub.example.com/')).toEqual(['example']);
	expect(await ids('https://example.test/')).toEqual(['exampletest']);
});

test('regex entries match the whole URL; "never" keeps an entry off its URL', async () => {
	expect(await ids('https://intranet.test/app/start')).toEqual(['intranet']);
	expect(await ids('https://intranet.test/other')).toEqual([]);
	expect(await ids('https://shop.test/')).toEqual(['shop']);
	expect(await ids('https://checkout.shop.test/pay')).toEqual([]);
	// "Never" means that host and port only: another port or a host below
	// it still gets the entry.
	expect(await ids('https://checkout.shop.test:8443/pay')).toEqual(['shop']);
	expect(await ids('https://eu.checkout.shop.test/pay')).toEqual(['shop']);
	expect(await ids('https://www.shop.test/')).toEqual(['shop']);
});

test('a sub frame gets only entries that fit its own origin and the top page', async () => {
	// Review Focus 2: a foreign iframe on the bank's page.
	expect(
		await ids('https://ads.test/login', 'https://bank.example/')
	).toEqual([]);
	expect(await ids('https://bank.example/', 'https://ads.test/')).toEqual([]);
	// The bank's own login frame on its page.
	expect(
		await ids('https://login.bank.example/', 'https://www.bank.example/')
	).toEqual(['bank']);
});

test('a candidate carries id, title, user name and the downgrade flag, no secret', async () => {
	const [bank] = await candidates(items, ['https://bank.example/'], check);
	expect(bank).toEqual({
		id: 'bank',
		title: 'Title bank',
		user: 'bank@user.test',
		downgrade: false,
	});
	const all = JSON.stringify(
		await candidates(items, ['http://bank.example/'], check)
	);
	expect(all).not.toContain('secret-');
	expect(all).not.toContain('JBSWY3DPEHPK3PXP');
	// An https entry on an http page: T8 asks first.
	expect(
		(await candidates(items, ['http://bank.example/'], check))[0].downgrade
	).toBe(true);
	expect(
		(await candidates(items, ['http://plain.test/'], check))[0].downgrade
	).toBe(false);
});

test('a regex entry on an http page asks first: a regex does not say which scheme it means', async () => {
	const regex = [
		entry('re', [url('^https?://intranet\\.test/.*$', 'regex')]),
	];
	const downgrade = async (page: string) =>
		(await candidates(regex, [page], check))[0].downgrade;
	// Its own question: the entry does not say https.
	expect(await downgrade('http://intranet.test/app')).toBe('regex');
	expect(await downgrade('https://intranet.test/app')).toBe(false);
	// With an https URL beside it, the https question.
	const both = [
		entry('both', [
			url('^https?://intranet\\.test/.*$', 'regex'),
			url('https://intranet.test'),
		]),
	];
	expect(
		(await candidates(both, ['http://intranet.test/app'], check))[0]
			.downgrade
	).toBe(true);
});

test('filling re-checks the entry against the asking frame: an id alone gets nothing', async () => {
	const all = new Map(items.map((e) => [e.id, e]));
	expect(
		await fillValues(all, 'bank', ['https://bank.example/login'], check)
	).toEqual({
		user: 'bank@user.test',
		password: 'secret-bank',
		totp: 'JBSWY3DPEHPK3PXP',
	});
	// Phishing, a foreign frame on the bank's page, the bank in a foreign
	// page, no pages at all.
	for (const pages of [
		['https://bank.example.evil.test/'],
		['https://ads.test/login', 'https://bank.example/'],
		['https://bank.example/login', 'https://ads.test/'],
		[],
	])
		expect(await fillValues(all, 'bank', pages, check), pages.join()).toBe(
			null
		);
	// The frame's own site's entry in a foreign frame, a "never" URL, the
	// trash, a note, an unknown id, no string.
	expect(
		await fillValues(
			all,
			'ads',
			['https://ads.test/', 'https://x.test/'],
			check
		)
	).toBe(null);
	expect(
		await fillValues(all, 'shop', ['https://checkout.shop.test/'], check)
	).toBe(null);
	for (const id of ['trashed', 'note', 'nope', { id: 'bank' }, undefined])
		expect(
			await fillValues(all, id, ['https://bank.example/'], check)
		).toBe(null);
});

const sender = (
	url: string,
	frameId: number,
	top: string,
	origin = new URL(url).origin
) =>
	({
		url,
		origin,
		frameId,
		tab: { id: 7, url: top },
	}) as unknown as Browser.runtime.MessageSender;

test('the pages come from the sender the browser reports', () => {
	expect(
		pagesOf(sender('https://bank.example/a', 0, 'https://bank.example/a'))
	).toEqual(['https://bank.example/a']);
	expect(
		pagesOf(sender('https://ads.test/f', 3, 'https://bank.example/'))
	).toEqual(['https://ads.test/f', 'https://bank.example/']);
	// A sandboxed frame (opaque origin), no tab, no URL: nothing.
	expect(
		pagesOf(
			sender('https://bank.example/', 2, 'https://bank.example/', 'null')
		)
	).toEqual([]);
	expect(pagesOf({ url: 'https://bank.example/', frameId: 0 })).toEqual([]);
	// Firefox reports no origin: the URLs alone.
	const firefox = sender('https://ads.test/f', 3, 'https://bank.example/');
	delete (firefox as { origin?: string }).origin;
	expect(pagesOf(firefox)).toEqual([
		'https://ads.test/f',
		'https://bank.example/',
	]);
	expect(
		pagesOf({ tab: { id: 1, url: 'https://x.test/' } } as never)
	).toEqual([]);
});

test('the user name of a first step narrows the second step for 5 minutes, per tab', () => {
	vi.useFakeTimers({ now: 1_000_000 });
	const list = [
		{ id: '1', title: 'A', user: 'ann', downgrade: false },
		{ id: '2', title: 'B', user: 'bob', downgrade: false },
	];
	const top = 'https://bank.example/step1';
	const step2 = sender(
		'https://bank.example/step2',
		0,
		'https://bank.example/step2'
	);
	// A foreign frame names no user.
	remember(sender('https://ads.test/', 3, top), 'ann');
	expect(recall(step2)).toBeUndefined();
	remember(sender(top, 0, top), ' bob ');
	expect(preferUser(list, recall(step2)).map((c) => c.id)).toEqual(['2']);
	expect(
		recall({ ...step2, tab: { id: 8, url: step2.url } } as typeof step2)
	).toBeUndefined();
	// A name no entry has narrows nothing.
	expect(preferUser(list, 'eve')).toEqual(list);
	vi.setSystemTime(1_000_000 + 5 * 60_000 + 1);
	expect(recall(step2)).toBeUndefined();
	remember(sender(top, 0, top), 'ann');
	expect(recall(step2)).toBe('ann');
	forget(7);
	expect(recall(step2)).toBeUndefined();
});

test('the remembered user name stays with its site: another site in the tab is not narrowed', () => {
	const at = (url: string) => sender(url, 0, url);
	remember(at('https://a.test/login'), 'me@mail.test');
	expect(recall(at('https://b.test/login'))).toBeUndefined();
	// A lookalike or another site under a public suffix is another site.
	expect(recall(at('https://a.test.evil.test/'))).toBeUndefined();
	remember(at('https://x.github.io/'), 'me');
	expect(recall(at('https://y.github.io/'))).toBeUndefined();
	// The second step on the same site, also on another host of it.
	remember(at('https://accounts.a.test/step1'), 'me@mail.test');
	expect(recall(at('https://accounts.a.test/step2'))).toBe('me@mail.test');
	expect(recall(at('https://login.a.test/password'))).toBe('me@mail.test');
	// Its frames ask with the top page's site.
	expect(recall(sender('https://login.a.test/f', 2, 'https://a.test/'))).toBe(
		'me@mail.test'
	);
	forget(7);
});
