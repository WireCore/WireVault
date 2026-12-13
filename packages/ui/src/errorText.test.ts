import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import { ApiError } from '@wirevault/client/lib/errors';
import en from './locales/en.json';
import de from './locales/de.json';
import { useErrorText } from './errorText';

function texts(locale: 'en' | 'de', errors: unknown[]) {
	let result: string[] = [];
	mount(
		{
			setup() {
				const text = useErrorText();
				result = errors.map(text);
				return () => null;
			},
		},
		{
			global: {
				plugins: [
					createI18n({ legacy: false, locale, messages: { en, de } }),
				],
			},
		}
	);
	return result;
}

test('WC-LIM names the limit and the number, WC-SUS the suspended area', () => {
	const limit = (limit: string, max: number) =>
		new ApiError('WC-LIM', 409, {
			code: 'WC-LIM',
			details: { limit, max },
		});
	const suspended = (scope: string) =>
		new ApiError('WC-SUS', 409, { code: 'WC-SUS', details: { scope } });
	const errors = [
		limit('items', 40),
		limit('vaults', 3),
		limit('members', 5),
		suspended('org'),
		suspended('private'),
	];
	const [items, vaults, members, org, own] = texts('en', errors);
	expect(items).toBe(
		en.wirecloud.limit
			.replace('{max}', '40')
			.replace('{limit}', en.wirecloud.limits.items)
	);
	expect(vaults).toContain('3');
	expect(vaults).toContain(en.wirecloud.limits.vaults);
	expect(members).toContain('5');
	expect(members).toContain(en.wirecloud.limits.members);
	expect(org).toBe(en.wirecloud.suspendedWrite.org);
	expect(own).toBe(en.wirecloud.suspendedWrite.private);
	const german = texts('de', errors);
	expect(german[0]).toContain('40');
	expect(german[0]).toContain(de.wirecloud.limits.items);
	expect(german[3]).toBe(de.wirecloud.suspendedWrite.org);
	// Without details the code alone still says what happened.
	const [bare] = texts('en', [new ApiError('WC-LIM', 409)]);
	expect(bare).toBe(en.errors['WC-LIM']);
});

test('WC-END says that the read-only time of the organisation has ended', () => {
	const error = new ApiError('WC-END', 403, { code: 'WC-END' });
	expect(texts('en', [error])).toEqual([en.errors['WC-END']]);
	expect(texts('de', [error])).toEqual([de.errors['WC-END']]);
	expect(de.errors['WC-END']).toContain('30 Tage');
});

test('ROTATE_UNKNOWN keeps recovery codes that were just shown valid', () => {
	const error = new Error('ROTATE_UNKNOWN');
	expect(texts('en', [error])).toEqual([en.errors.ROTATE_UNKNOWN]);
	expect(texts('de', [error])).toEqual([de.errors.ROTATE_UNKNOWN]);
	// After a failed proof of the new key its codes were shown: they count.
	expect(en.errors.ROTATE_UNKNOWN).toContain('just shown');
	expect(de.errors.ROTATE_UNKNOWN).toContain(
		'gerade neue Recovery-Codes angezeigt'
	);
});

test('the data vault codes of the client read as text, never as the code', () => {
	const errors = [
		new Error('ITEM_NOT_FOUND'),
		new Error('DATA_VAULT_LOCKED'),
		new Error('ORG_META_UNREADABLE'),
		new ApiError('DV-ROLE', 403),
		new ApiError('DV-OP', 403),
	];
	for (const [locale, m] of [
		['en', en.errors],
		['de', de.errors],
	] as const) {
		const shown = texts(locale, errors);
		expect(shown).toEqual([
			m.ITEM_NOT_FOUND,
			m.DATA_VAULT_LOCKED,
			m.ORG_META_UNREADABLE,
			m['DV-ROLE'],
			m['DV-OP'],
		]);
		expect(shown).not.toContain(m.generic);
		expect(shown.join(' ')).not.toMatch(/[A-Z]{2,}[_-][A-Z]/);
	}
	// A recovery locks the own types: the way back is named.
	expect(de.errors.DATA_VAULT_LOCKED).toContain('Gesperrte Daten');
});

test('DC-CODE tells the desktop connect code is not valid, never the code', () => {
	const error = new ApiError('DC-CODE', 400, { code: 'DC-CODE' });
	expect(texts('en', [error])).toEqual([en.errors['DC-CODE']]);
	expect(texts('de', [error])).toEqual([de.errors['DC-CODE']]);
	expect(en.errors['DC-CODE']).not.toBe(en.errors.generic);
});
