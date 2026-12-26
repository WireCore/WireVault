import { readFileSync } from 'node:fs';
import type { DecryptedItem, Meta } from '@wirevault/client/stores/items';
import { expect, test } from 'vitest';
import {
	allowed,
	applySaved,
	fillOf,
	matchesFor,
	requester,
	sheetSite,
	targetOf,
	type FillRequest,
	type UrlField,
} from './autofill';

// The same cases as MatchingTest.kt (Gradle) runs on the Kotlin side.
const { cases } = JSON.parse(
	// eslint-disable-next-line security/detect-non-literal-fs-filename -- the repository's own case file
	readFileSync(
		new URL('../../modules/autofill/match-cases.json', import.meta.url),
		'utf8'
	)
) as {
	cases: (FillRequest & { name: string; urls: UrlField[]; fill: boolean })[];
};

test.each(cases)('$name', (c) => {
	expect(allowed(targetOf(c), c.urls)).toBe(c.fill);
});

const login = (
	id: string,
	title: string,
	url: string,
	extra: Partial<DecryptedItem> = {}
): DecryptedItem =>
	({
		id,
		vaultId: 'v',
		deletedAt: null,
		item: {
			type: 'login',
			templateVersion: 1,
			title,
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
							value: `${id}@x`,
						},
						{
							id: 'password',
							type: 'concealed',
							role: 'password',
							label: null,
							value: `pw-${id}`,
						},
						{
							id: 'url',
							type: 'url',
							role: null,
							label: null,
							value: url,
						},
					],
				},
			],
		},
		...extra,
	}) as unknown as DecryptedItem;

test('the sheet lists matching logins, the last used first, then by title', () => {
	const items = [
		login('1', 'GitHub privat', 'https://github.com'),
		login('2', 'GitHub', 'https://github.com/login'),
		login('3', 'Gitea', 'https://gitea.example'),
		login('4', 'Alt', 'https://github.com', { deletedAt: '2026-01-01' }),
		{
			...login('5', 'Notiz', 'https://github.com'),
			item: {
				...login('5', 'Notiz', 'https://github.com').item,
				type: 'note',
			},
		},
	];
	const metas = new Map<string, Meta>([
		['1', { lastUsedAt: '2026-12-20T10:00:00Z' } as Meta],
	]);
	const target = targetOf({
		webDomain: 'github.com',
		package: 'com.android.chrome',
		browser: true,
	})!;
	expect(matchesFor(target, items, metas).map((e) => e.id)).toEqual([
		'1',
		'2',
	]);
	// An app without a match: every login, searched, but never one whose
	// "never" URL names the app.
	const vetoed = login('6', 'Abc', 'androidapp://com.x');
	vetoed.item.sections[0].fields[2].match = 'never';
	const app = targetOf({ package: 'com.x', browser: false })!;
	expect(matchesFor(app, [...items, vetoed], metas)).toEqual([]);
	expect(
		matchesFor(app, [...items, vetoed], metas, true).map((e) => e.id)
	).toEqual(['1', '3', '2']);
});

test('the sheet names an app that reports a web domain with its package; a known browser and an app without one stay unnamed', () => {
	const posing = {
		webDomain: 'bank.example',
		package: 'com.evil.app',
		browser: true,
		label: 'Chrome',
		appName: 'Chrome (com.evil.app)',
	};
	const web = targetOf(posing)!;
	expect(requester(web, posing)).toBe('Chrome (com.evil.app)');
	// Never the label alone; without the native name, the package.
	expect(requester(web, { ...posing, appName: null })).toBe('com.evil.app');
	expect(requester(web, { ...posing, appName: '' })).toBe('com.evil.app');
	const chrome = {
		...posing,
		package: 'com.android.chrome',
		appName: 'Chrome (com.android.chrome)',
	};
	expect(requester(web, { ...chrome, knownBrowser: true })).toBe(null);
	expect(requester(web, { ...chrome, knownBrowser: false })).toBe(
		'Chrome (com.android.chrome)'
	);
	const plain = {
		package: 'com.x',
		browser: false,
		knownBrowser: false,
		appName: 'X (com.x)',
	};
	expect(requester(targetOf(plain)!, plain)).toBeNull();
});

test('the title names a site by its host, an app by its name with the package', () => {
	const web = targetOf({
		webDomain: 'bank.example',
		package: 'com.evil.app',
		browser: true,
	})!;
	expect(sheetSite(web, { appName: 'Bank (com.evil.app)' })).toBe(
		'bank.example'
	);
	const app = targetOf({ package: 'com.evil.app', browser: false })!;
	expect(sheetSite(app, { appName: 'Meine Bank (com.evil.app)' })).toBe(
		'Meine Bank (com.evil.app)'
	);
	expect(sheetSite(app, {})).toBe('com.evil.app');
});

test('filling takes user name, password and the TOTP secret by role', () => {
	const item = login('1', 'A', 'https://a.example').item;
	item.sections[0].fields.push({
		id: 'otp',
		type: 'totp',
		role: null,
		label: null,
		value: 'JBSWY3DPEHPK3PXP',
	});
	expect(fillOf(item)).toEqual({
		username: '1@x',
		password: 'pw-1',
		totp: 'JBSWY3DPEHPK3PXP',
	});
});

test('a saved login fills the new draft without overwriting typed values', () => {
	const draft = login('n', '', '').item;
	for (const f of draft.sections[0].fields) f.value = '';
	applySaved(draft, {
		title: 'bank.example',
		url: 'https://login.bank.example',
		username: 'me',
		password: 'secret',
	});
	expect(draft.title).toBe('bank.example');
	expect(draft.sections[0].fields.map((f) => f.value)).toEqual([
		'me',
		'secret',
		'https://login.bank.example',
	]);
	// "Neu anlegen": no values, only the site.
	const fresh = login('m', '', '').item;
	for (const f of fresh.sections[0].fields) f.value = '';
	applySaved(fresh, { title: 'Bank', url: 'androidapp://com.bank' });
	expect(fresh.sections[0].fields.map((f) => f.value)).toEqual([
		'',
		'',
		'androidapp://com.bank',
	]);
});
