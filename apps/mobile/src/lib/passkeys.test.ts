import type { DecryptedItem } from '@wirevault/client/stores/items';
import type { VaultInfo } from '@wirevault/client/stores/items';
import { expect, test, vi } from 'vitest';
import { dispatch } from '../../modules/core/src';
import {
	answerTo,
	passkeysFor,
	saveTargets,
	signPasskey,
	valueOf,
	withPasskey,
	withoutPasskey,
	type PasskeyValue,
} from './passkeys';

vi.mock('../../modules/autofill/passkeys', () => ({ passkeys: null }));
vi.mock('./locking', () => ({ lockIfDue: async () => {} }));
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));

const key = (credentialId: string, rpId: string): PasskeyValue => ({
	credentialId,
	rpId,
	userHandle: 'AQID',
	userName: `${credentialId}@example.com`,
	userDisplayName: credentialId,
	privateKey: 'MIGH',
	algorithm: -7,
	signCount: 0,
	createdAt: '2026-12-12T10:00:00Z',
	discoverable: true,
});

const login = (
	id: string,
	urls: { value: string; match?: string }[],
	keys: PasskeyValue[] = [],
	extra: Partial<DecryptedItem> = {}
): DecryptedItem =>
	({
		id,
		vaultId: 'v',
		deletedAt: null,
		revision: 1,
		updatedAt: '',
		item: {
			type: 'login',
			templateVersion: 1,
			title: id,
			sections: [
				{
					id: 'main',
					label: null,
					fields: [
						...urls.map((u, i) => ({
							id: `u${i}`,
							type: 'url',
							role: null,
							label: null,
							value: u.value,
							match: u.match ?? null,
						})),
						...keys.map((value, i) => ({
							id: `pk${i}`,
							type: 'passkey',
							role: null,
							label: null,
							value,
						})),
					],
				},
			],
		},
		...extra,
	}) as DecryptedItem;

const items = [
	login(
		'Git',
		[{ value: 'https://git.nordlicht.example' }],
		[key('a', 'git.nordlicht.example'), key('b', 'nordlicht.example')]
	),
	login(
		'Bank',
		[
			{ value: 'https://bank.example' },
			{ value: 'androidapp://com.bank.app' },
		],
		[key('c', 'bank.example')]
	),
	login('Old', [], [key('d', 'git.nordlicht.example')], {
		deletedAt: '2026-12-01T00:00:00Z',
	}),
	login(
		'Vetoed',
		[{ value: 'androidapp://com.bank.app', match: 'never' }],
		[key('e', 'bank.example')]
	),
];

const ids = (found: { value: PasskeyValue }[]) =>
	found.map((p) => p.value.credentialId);

test('a call gets only its rpId’s passkeys, out of the trash', () => {
	expect(
		ids(passkeysFor(items, { rpId: 'git.nordlicht.example', ids: [] }))
	).toEqual(['a']);
	expect(
		ids(passkeysFor(items, { rpId: 'nordlicht.example', ids: [] }))
	).toEqual(['b']);
	expect(ids(passkeysFor(items, { rpId: 'evil.example', ids: [] }))).toEqual(
		[]
	);
});

test('an allow list narrows the passkeys', () => {
	expect(
		ids(passkeysFor(items, { rpId: 'bank.example', ids: ['x'] }))
	).toEqual([]);
	expect(
		ids(passkeysFor(items, { rpId: 'bank.example', ids: ['c', 'x'] }))
	).toEqual(['c']);
});

test('an app gets only passkeys of logins that store it', () => {
	const call = { rpId: 'bank.example', ids: [] };
	expect(
		ids(passkeysFor(items, { ...call, package: 'com.bank.app' }))
	).toEqual(['c']);
	expect(ids(passkeysFor(items, { ...call, package: 'com.evil' }))).toEqual(
		[]
	);
	expect(
		ids(
			passkeysFor(items, {
				rpId: 'git.nordlicht.example',
				ids: [],
				package: 'com.bank.app',
			})
		)
	).toEqual([]);
});

test('the service hears nothing while locked, no key when unlocked', () => {
	const query = {
		id: 1,
		rpId: 'git.nordlicht.example',
		ids: [],
		host: 'git.nordlicht.example',
		package: null,
	};
	expect(answerTo(query, items, false)).toBeNull();
	const answer = answerTo(query, items, true);
	expect(answer).toEqual([['a', 'a@example.com', 'Git']]);
	expect(JSON.stringify(answer)).not.toContain('MIGH');
});

test('a new passkey goes into writable logins of the page with room', () => {
	const vaults = [
		{ id: 'v', role: 'write' },
		{ id: 'r', role: 'read' },
	] as VaultInfo[];
	const access = { vaults, shared: new Map() };
	const full = login(
		'Full',
		[{ value: 'https://git.nordlicht.example' }],
		Array.from({ length: 8 }, (_, i) => key(`f${i}`, 'x'))
	);
	const readOnly = login(
		'Read',
		[{ value: 'https://git.nordlicht.example' }],
		[],
		{ vaultId: 'r' }
	);
	const all = [...items, full, readOnly];
	const titles = (origin: string, ro = false) =>
		saveTargets(all, access, origin, ro).map((e) => e.item.title);
	expect(titles('https://git.nordlicht.example')).toEqual(['Git']);
	expect(titles('https://login.bank.example')).toEqual(['Bank']);
	// No https login on an http page (as filling); none while read-only.
	expect(titles('http://git.nordlicht.example')).toEqual([]);
	expect(titles('https://git.nordlicht.example', true)).toEqual([]);
	expect(titles('android:apk-key-hash:x')).toEqual([]);
});

test('the field value and the item take the core’s passkey', () => {
	const made = {
		credentialId: 'AAEC',
		privateKey: 'MIGH',
		authenticatorData: 'x',
		attestationObject: 'y',
		publicKey: 'z',
	};
	const user = { id: 'AQID', name: 'jona', displayName: 'Jona' };
	const value = valueOf(made, 'localhost', user, new Date(0));
	expect(value).toEqual({
		credentialId: 'AAEC',
		rpId: 'localhost',
		userHandle: 'AQID',
		userName: 'jona',
		userDisplayName: 'Jona',
		privateKey: 'MIGH',
		algorithm: -7,
		signCount: 0,
		createdAt: '1970-01-01T00:00:00.000Z',
		discoverable: true,
	});
	const item = withPasskey(items[1].item, value);
	expect(item.sections[0].fields.at(-1)).toMatchObject({
		type: 'passkey',
		value,
	});
	expect(items[1].item.sections[0].fields).toHaveLength(3);
	// Taken out again (a refused creation): only that passkey goes.
	expect(withoutPasskey(item, 'AAEC')).toEqual(items[1].item);
	expect(withoutPasskey(items[0].item, 'a').sections[0].fields).toHaveLength(
		2
	);
});

test('the core signs with the stored key over the hash’s bytes', async () => {
	vi.mocked(dispatch).mockResolvedValue(
		JSON.stringify({ result: { authenticatorData: 'x', signature: 'y' } })
	);
	const value = key('a', 'localhost');
	// base64url without padding: 0xfb 0xff.
	expect(await signPasskey(value, '-_8')).toEqual({
		authenticatorData: 'x',
		signature: 'y',
	});
	expect(JSON.parse(vi.mocked(dispatch).mock.calls[0][0])).toEqual({
		type: 'passkeySign',
		args: ['MIGH', 'localhost', { $b64: '+/8=' }],
	});
});
