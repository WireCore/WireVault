import type { DecryptedItem } from '@wirevault/client/stores/items';
import type { OrgInfo } from '@wirevault/client/stores/orgs';
import type { FieldJs } from '@wirevault/core-wasm';
import { describe, expect, it } from 'vitest';
import {
	canChangeMeta,
	heroLine,
	linkedItem,
	linkedServers,
	masked,
	plainText,
	readOnlyNotice,
	shownSections,
	shownText,
	webLink,
	formatMonth,
	wifiPayload,
} from './itemView';

const f = (id: string, type: string, value: unknown, extra = {}): FieldJs => ({
	id,
	type,
	role: null,
	label: null,
	value,
	...extra,
});
const entry = (
	id: string,
	type: string,
	fields: FieldJs[] = [],
	vaultId = 'v1',
	title = id
) =>
	({
		id,
		vaultId,
		deletedAt: null,
		item: { type, title, sections: [{ id: 'main', label: null, fields }] },
	}) as unknown as DecryptedItem;

describe('fields', () => {
	it('leave out empty text-like fields and empty sections', () => {
		const item = {
			type: 'login',
			title: 'x',
			sections: [
				{
					id: 'main',
					label: null,
					fields: [
						f('username', 'text', 'jona'),
						f('totp', 'totp', ''),
						f('flag', 'boolean', false),
					],
				},
				{ id: 'env', label: null, fields: [f('a', 'text', null)] },
			],
		};
		const shown = shownSections(item as never);
		expect(shown).toHaveLength(1);
		expect(shown[0].fields.map((x) => x.id)).toEqual(['username', 'flag']);
	});

	it('hide card numbers but their last four, CVV and PIN by length, the rest with twelve dots', () => {
		expect(
			masked(f('number', 'concealed', '4111 1111 1111 4417'), 'card')
		).toBe('•••• •••• •••• 4417');
		expect(masked(f('cvv', 'concealed', '123'), 'card')).toBe('•••');
		expect(masked(f('pin', 'concealed', '1234'), 'card')).toBe('••••');
		expect(masked(f('password', 'concealed', 'short'), 'login')).toBe(
			'••••••••••••'
		);
	});

	it('show months, days, numbers and addresses as people read them', () => {
		expect(plainText(f('expiry', 'monthYear', '2027-02'), 'de')).toBe(
			'02/2027'
		);
		expect(plainText(f('validUntil', 'date', '2027-01-21'), 'de')).toBe(
			'21.01.2027'
		);
		expect(plainText(f('port', 'number', '22'), 'de')).toBe('22');
		expect(
			plainText(
				f('address', 'address', {
					street: 'Hafenweg 1',
					postalCode: '20457',
					city: 'Hamburg',
					region: '',
					country: 'DE',
				}),
				'de'
			)
		).toBe('Hafenweg 1\n20457 Hamburg\nDE');
		expect(plainText(f('totp', 'totp', 'x'), 'de')).toBeNull();
		expect(plainText(f('key', 'sshKey', {}), 'de')).toBeNull();
		expect(formatMonth('2027-02', 'de')).toBe('Februar 2027');
		expect(formatMonth('2027-02', 'en')).toBe('February 2027');
	});

	it('open only web links', () => {
		expect(webLink(f('url', 'url', 'https://github.com'))).toBe(
			'https://github.com/'
		);
		expect(webLink(f('url', 'url', 'javascript:alert(1)'))).toBeNull();
		expect(webLink(f('url', 'url', 'github.com'))).toBeNull();
		expect(
			webLink(f('url', 'url', 'https://a.example', { match: 'regex' }))
		).toBeNull();
		expect(webLink(f('notes', 'text', 'https://a.example'))).toBeNull();
	});

	it('show a web link as its host, anything else in full', () => {
		expect(
			shownText(f('url', 'url', 'https://github.com/login?next=/'), 'de')
		).toBe('github.com');
		expect(
			shownText(f('url', 'url', 'http://localhost:8088/x'), 'de')
		).toBe('localhost:8088');
		expect(
			shownText(f('url', 'url', 'https://user:pw@a.example/'), 'de')
		).toBe('a.example');
		expect(
			shownText(
				f('url', 'url', '^https://a\\.example', { match: 'regex' }),
				'de'
			)
		).toBe('^https://a\\.example');
		expect(
			shownText(f('url', 'url', 'androidapp://com.example.app'), 'de')
		).toBe('androidapp://com.example.app');
		expect(shownText(f('user', 'text', 'jona'), 'de')).toBe('jona');
		expect(
			shownText(
				f('url', 'url', 'https://xn--bcher-kva.example:8443/'),
				'de'
			)
		).toBe('bücher.example:8443');
		expect(
			shownText(f('url', 'url', 'https://bücher.example/'), 'de')
		).toBe('bücher.example');
		// Mixed scripts stay in punycode: a Cyrillic "а" in "apple".
		expect(
			shownText(f('url', 'url', 'https://xn--pple-43d.com/'), 'de')
		).toBe('xn--pple-43d.com');
		expect(shownText(f('url', 'url', 'https://пример.рф/'), 'de')).toBe(
			'пример.рф'
		);
		expect(shownText(f('url', 'url', 'https://bücher.de/'), 'de')).toBe(
			'bücher.de'
		);
	});
});

describe('links between items', () => {
	const key = entry('k1', 'sshKey', [], 'v1', 'web-01 Deploy');
	const server = entry('s1', 'server', [
		f('sshKeyRef', 'reference', 'web-01 Deploy'),
	]);
	const other = entry('s2', 'server', [f('sshKeyRef', 'reference', 'k1')]);
	const items = new Map([key, server, other].map((e) => [e.id, e]));

	it('find the servers of an SSH key by its title or id', () => {
		expect(linkedServers(key, items).map((e) => e.id)).toEqual([
			's1',
			's2',
		]);
		expect(linkedServers(server, items)).toEqual([]);
	});

	it('resolve a reference to an item', () => {
		expect(linkedItem(f('r', 'reference', 'k1'), items)?.id).toBe('k1');
		expect(
			linkedItem(f('r', 'reference', 'web-01 Deploy'), items)?.id
		).toBe('k1');
		expect(linkedItem(f('r', 'reference', 'nothing'), items)).toBeNull();
	});
});

describe('read only', () => {
	const access = {
		vaults: [
			{ id: 'v1', orgId: null },
			{ id: 'priv', orgId: null, suspended: true },
			{ id: 'org', orgId: 'o1', suspended: true },
		] as never,
		shared: new Map([['shared', {} as never]]),
	};
	const orgs = [
		{
			id: 'o1',
			name: 'Nordlicht GmbH',
			readOnlyUntil: '2027-01-21T00:00:00Z',
		},
	] as OrgInfo[];

	it('lets the meta change only in own, writable vaults while the app may write', () => {
		expect(canChangeMeta(access, entry('a', 'login'), false)).toBe(true);
		expect(canChangeMeta(access, entry('a', 'login'), true)).toBe(false);
		expect(
			canChangeMeta(access, entry('shared', 'login', [], 'x'), false)
		).toBe(false);
		expect(
			canChangeMeta(access, entry('b', 'login', [], 'org'), false)
		).toBe(false);
	});

	it('names the suspended org and until when it stays readable', () => {
		expect(readOnlyNotice(access, orgs, entry('a', 'login'))).toBeNull();
		expect(
			readOnlyNotice(access, orgs, entry('b', 'login', [], 'org'))
		).toEqual({
			until: '2027-01-21T00:00:00Z',
			org: 'Nordlicht GmbH',
		});
		expect(
			readOnlyNotice(access, orgs, entry('c', 'login', [], 'priv'))
		).toEqual({
			until: null,
			org: null,
		});
	});
});

it('builds the hero line from type, vault and org', () => {
	expect(
		heroLine(
			entry('a', 'login'),
			'Zugangsdaten',
			'Infrastruktur',
			'Nordlicht GmbH'
		)
	).toBe('Infrastruktur, Nordlicht GmbH');
	expect(
		heroLine(entry('a', 'card'), 'Karte', 'Buchhaltung', 'Nordlicht GmbH')
	).toBe('Karte, Buchhaltung');
	expect(heroLine(entry('a', 'login'), 'Zugangsdaten', 'Privat', null)).toBe(
		'Privat'
	);
});

it('builds the Wi-Fi QR payload as the web app', () => {
	expect(wifiPayload('Hafen;5G', 'pa:ss', 'wpa2')).toBe(
		'WIFI:T:WPA;S:Hafen\\;5G;P:pa\\:ss;H:false;;'
	);
	expect(wifiPayload('Gast', '', 'WPA')).toBe(
		'WIFI:T:nopass;S:Gast;H:false;;'
	);
	expect(wifiPayload('Alt', 'x', 'WEP')).toBe(
		'WIFI:T:WEP;S:Alt;P:x;H:false;;'
	);
});
