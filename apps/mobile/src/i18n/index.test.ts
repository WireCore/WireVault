import { describe, expect, it } from 'vitest';
import { dictionaries, pickLocale, setLocale, t } from './index';

const placeholders = (text: string) =>
	[...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('texts', () => {
	it('exist in German and English for the same keys, none empty', () => {
		const de = Object.keys(dictionaries.de).sort();
		expect(Object.keys(dictionaries.en).sort()).toEqual(de);
		for (const [lang, texts] of Object.entries(dictionaries))
			for (const [key, text] of Object.entries(texts))
				expect(text.trim(), `${lang} ${key}`).not.toBe('');
	});

	it('use the same placeholders in both languages', () => {
		for (const [key, text] of Object.entries(dictionaries.de))
			expect(
				placeholders(
					dictionaries.en[key as keyof typeof dictionaries.de]
				),
				key
			).toEqual(placeholders(text));
	});

	it('name the five tabs as the boards do', () => {
		setLocale('de');
		expect(
			(['vault', 'codes', 'generator', 'security', 'more'] as const).map(
				(tab) => t(`nav.${tab}`)
			)
		).toEqual(['Tresor', 'Codes', 'Generator', 'Sicherheit', 'Mehr']);
		setLocale('en');
		expect(t('nav.vault')).toBe('Vault');
		setLocale('de');
	});
});

it('takes the device language when the app has it, German otherwise', () => {
	expect(pickLocale('en-GB')).toBe('en');
	expect(pickLocale('de-AT')).toBe('de');
	expect(pickLocale('fr-FR')).toBe('de');
	expect(pickLocale(undefined)).toBe('de');
});
