import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import * as wasm from '../pkg/core.js';
import type { ItemJs, MatchMode } from '../pkg/core.js';

const { initSync, isHttpDowngrade, newSymmetricKey, openItem, sealItem } = wasm;
const vectors = JSON.parse(
	readFileSync(
		new URL(
			'../../../crates/core/tests/vectors/item-match-passkey.json',
			import.meta.url
		),
		'utf8'
	)
) as {
	item: ItemJs;
	suffixes: string[];
	matches: {
		value: string;
		mode: MatchMode;
		page: string;
		expected: boolean;
	}[];
};

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

// A stand-in for `tldts` `getDomain(host, { allowPrivateDomains: true })`.
const registrableDomain = (host: string) => {
	const suffix = vectors.suffixes
		.filter((s) => host.endsWith(`.${s}`))
		.sort((a, b) => b.length - a.length)[0];
	if (!suffix) return null;
	const label = host
		.slice(0, -suffix.length - 1)
		.split('.')
		.pop();
	return `${label}.${suffix}`;
};

test('urlMatches follows the vectors with a JS suffix lookup', () => {
	for (const c of vectors.matches)
		expect(
			wasm.urlMatches(c.value, c.mode, c.page, registrableDomain),
			JSON.stringify(c)
		).toBe(c.expected);
});

test('urlMatches asks the lookup for both hosts; null or a throw means exact host', () => {
	const asked: string[] = [];
	const spy = (host: string) => {
		asked.push(host);
		return registrableDomain(host);
	};
	expect(
		wasm.urlMatches(
			'https://Bank.example',
			'domain',
			'https://www.bank.example./',
			spy
		)
	).toBe(true);
	expect(asked).toEqual(['bank.example', 'www.bank.example']);
	expect(
		wasm.urlMatches(
			'https://a.bank.example',
			'domain',
			'https://b.bank.example/',
			() => null
		)
	).toBe(false);
	const boom = () => {
		throw new Error('x');
	};
	expect(
		wasm.urlMatches(
			'https://a.bank.example',
			'domain',
			'https://b.bank.example/',
			boom
		)
	).toBe(false);
	expect(
		wasm.urlMatches(
			'https://bank.example',
			'domain',
			'https://bank.example/',
			boom
		)
	).toBe(true);
	expect(() =>
		wasm.urlMatches('x', 'exact' as MatchMode, 'https://x/', spy)
	).toThrow('ITEM_INVALID');
});

test('isHttpDowngrade flags an https entry on an http page', () => {
	expect(
		isHttpDowngrade('https://bank.example', 'http://bank.example/')
	).toBe(true);
	expect(isHttpDowngrade('bank.example', 'http://bank.example/')).toBe(true);
	expect(
		isHttpDowngrade('https://bank.example', 'https://bank.example/')
	).toBe(false);
});

test('an item with match and passkey fields seals and opens unchanged', () => {
	const key = newSymmetricKey();
	const env = sealItem(key, 'i1', 1, vectors.item);
	expect(openItem(key, env, 'i1', 1, 1)).toEqual(vectors.item);
	const bad = structuredClone(vectors.item);
	bad.sections[0].fields[0].match = 'exact' as MatchMode;
	expect(() => sealItem(key, 'i1', 1, bad)).toThrow('ITEM_INVALID');
});
