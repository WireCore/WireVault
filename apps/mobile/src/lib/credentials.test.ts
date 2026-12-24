import type { DecryptedItem, VaultInfo } from '@wirevault/client/stores/items';
import type { ItemJs } from '@wirevault/core-wasm';
import { expect, test, vi } from 'vitest';
import {
	handoverOf,
	identitiesOf,
	savePending,
	type HandoverPasskey,
} from './credentials';
import type { PasskeyValue } from './passkeys';

vi.mock('../../modules/autofill/credentials', () => ({ credentials: null }));
vi.mock('../../modules/autofill/passkeys', () => ({ passkeys: null }));
vi.mock('../../modules/device', () => ({ device: {} }));
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));
vi.mock('./biometric', () => ({ biometric: { enabled: true } }));
vi.mock('./connection', () => ({ onAccountGone: vi.fn() }));
vi.mock('./compat', () => ({ compat: { readOnly: false } }));

const key = (credentialId: string, rpId: string): PasskeyValue => ({
	credentialId,
	rpId,
	userHandle: 'AQID',
	userName: 'jona',
	userDisplayName: 'Jona',
	privateKey: 'MIGH',
	algorithm: -7,
	signCount: 0,
	createdAt: '2026-12-12T10:00:00.000Z',
	discoverable: true,
});

const entry = (
	id: string,
	type: string,
	fields: object[],
	extra: Partial<DecryptedItem> = {}
): DecryptedItem =>
	({
		id,
		vaultId: 'v',
		deletedAt: null,
		revision: 1,
		updatedAt: '',
		item: {
			type,
			templateVersion: 1,
			title: id,
			sections: [{ id: 'main', label: null, fields }],
		},
		...extra,
	}) as DecryptedItem;

const field = (id: string, type: string, value: unknown, more = {}) => ({
	id,
	type,
	role: null,
	label: null,
	value,
	...more,
});

const github = entry('GitHub', 'login', [
	field('username', 'text', 'jona@nordlicht.example'),
	field('password', 'concealed', 'geheim'),
	field('u', 'url', 'https://github.com', { match: 'domain' }),
	field('n', 'url', 'https://gist.github.com', { match: 'never' }),
	field('notes', 'text', 'Notiz'),
	field('totp', 'totp', 'JBSWY3DPEHPK3PXP'),
	field('pk', 'passkey', key('c1', 'github.com')),
]);

test('the hand-over holds logins and passkeys, nothing else', () => {
	const items = [
		github,
		entry('Trash', 'login', [field('password', 'concealed', 'x')], {
			deletedAt: '2026-12-01',
		}),
		entry('No password', 'login', [field('username', 'text', 'a')]),
		entry('Note', 'note', [field('password', 'concealed', 'not a login')]),
		entry('Key holder', 'identity', [
			field('pk', 'passkey', key('c2', 'id.example')),
		]),
	];
	const handover = handoverOf(items, 'time:123');
	expect(handover.boot).toBe('time:123');
	expect(handover.logins).toEqual([
		{
			id: 'GitHub',
			initials: 'GH',
			title: 'GitHub',
			username: 'jona@nordlicht.example',
			password: 'geheim',
			urls: [
				{ value: 'https://github.com', match: 'domain' },
				{ value: 'https://gist.github.com', match: 'never' },
			],
			passkeys: [
				{
					credentialId: 'c1',
					rpId: 'github.com',
					userHandle: 'AQID',
					userName: 'jona',
					userDisplayName: 'Jona',
					privateKey: 'MIGH',
					createdAt: '2026-12-12T10:00:00.000Z',
				},
			],
		},
		expect.objectContaining({
			id: 'Key holder',
			password: '',
			passkeys: [expect.objectContaining({ credentialId: 'c2' })],
		}),
	]);
	const text = JSON.stringify(handover);
	expect(text).not.toContain('Notiz');
	expect(text).not.toContain('JBSWY3DPEHPK3PXP');
	expect(text).not.toContain('not a login');
	expect(identitiesOf(handover)).toEqual([
		['c1', 'github.com', 'jona', 'AQID', 'GitHub'],
		['c2', 'id.example', 'jona', 'AQID', 'Key holder'],
	]);
});

const pending = (credentialId: string, rpId: string): HandoverPasskey => ({
	credentialId,
	rpId,
	userHandle: 'BAUG',
	userName: 'neu@example.com',
	userDisplayName: 'neu@example.com',
	privateKey: 'MIGH',
	createdAt: '2026-12-24T10:00:00Z',
});

function store(list: DecryptedItem[]) {
	const items = new Map(list.map((e) => [e.id, e]));
	const vaults = [{ id: 'v', role: 'write' }] as VaultInfo[];
	return {
		items,
		vaults,
		shared: new Map(),
		create: vi.fn(async (type: string, vaultId: string) => {
			const draft = entry(
				'new',
				type,
				[
					field('username', 'text', ''),
					field('password', 'concealed', ''),
					field('url', 'url', ''),
				],
				{ vaultId }
			);
			draft.item.title = '';
			return draft;
		}),
		save: vi.fn(async (next: DecryptedItem) => {
			items.set(next.id, next);
			return next;
		}),
	};
}

const passkeysOf = (item: ItemJs) =>
	item.sections
		.flatMap((s) => s.fields)
		.filter((f) => f.type === 'passkey')
		.map((f) => (f.value as PasskeyValue).credentialId);

test("the extension's passkeys go into the site's login, else a new one, once", async () => {
	const items = store([github]);
	await savePending(items as never, [
		pending('c1', 'github.com'),
		pending('c3', 'github.com'),
		pending('c4', 'neu.example'),
	]);
	// c1 is in the vault already.
	expect(items.save).toHaveBeenCalledTimes(2);
	expect(passkeysOf(items.items.get('GitHub')!.item)).toEqual(['c1', 'c3']);
	const created = items.items.get('new')!;
	expect(items.create).toHaveBeenCalledWith('login', 'v');
	expect(created.item.title).toBe('neu.example');
	expect(passkeysOf(created.item)).toEqual(['c4']);
	const value = created.item.sections[0].fields.find(
		(f) => f.type === 'passkey'
	)!.value as PasskeyValue;
	expect(value).toMatchObject({
		rpId: 'neu.example',
		algorithm: -7,
		signCount: 0,
		discoverable: true,
		createdAt: '2026-12-24T10:00:00.000Z',
	});
	const url = created.item.sections[0].fields.find((f) => f.type === 'url');
	expect(url?.value).toBe('https://neu.example');

	// Run again (a save stopped halfway): nothing twice.
	await savePending(items as never, [
		pending('c3', 'github.com'),
		pending('c4', 'neu.example'),
	]);
	expect(items.save).toHaveBeenCalledTimes(2);
});
