import type { DecryptedItem, VaultInfo } from '@wirevault/client/stores/items';
import type { ItemJs } from '@wirevault/core-wasm';
import { beforeEach, expect, test, vi } from 'vitest';
import {
	handoverOf,
	identitiesOf,
	savePending,
	startCredentials,
	sync,
	type HandoverPasskey,
} from './credentials';
import type { PasskeyValue } from './passkeys';

// The native module and the app state `sync` reads, changed per test.
const state = vi.hoisted(() => ({
	native: {
		store: vi.fn(async () => {}),
		clear: vi.fn(async () => {}),
		pending: vi.fn((): string | null => null),
		dropPending: vi.fn(),
	},
	biometric: { enabled: true },
	compat: { readOnly: false },
	vault: { status: 'unlocked' },
	vaultData: { state: 'done' },
	items: null as ReturnType<typeof store> | null,
	gone: [] as (() => Promise<void>)[],
}));
vi.mock('../../modules/autofill/credentials', () => ({
	credentials: state.native,
}));
vi.mock('../../modules/autofill/passkeys', () => ({ passkeys: null }));
vi.mock('./locking', () => ({ lockIfDue: async () => {} }));
vi.mock('../../modules/device', () => ({
	device: { bootId: () => 'time:1' },
}));
vi.mock('../../modules/core/src', () => ({
	dispatch: vi.fn(),
	dispatchStream: vi.fn(),
}));
vi.mock('./biometric', () => ({ biometric: state.biometric }));
vi.mock('./connection', () => ({
	onAccountGone: (cleanup: () => Promise<void>) => state.gone.push(cleanup),
}));
vi.mock('./compat', () => ({ compat: state.compat }));
vi.mock('./vaultData', () => ({
	vaultData: state.vaultData,
	loadVault: vi.fn(),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => state.vault,
}));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => state.items,
}));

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

beforeEach(() => {
	vi.clearAllMocks();
	state.native.pending.mockReturnValue(null);
	state.biometric.enabled = true;
	state.compat.readOnly = false;
	state.vault.status = 'unlocked';
	state.vaultData.state = 'done';
});

test('unlocked with Face ID on: pending passkeys saved and dropped, then a fresh hand-over', async () => {
	const items = store([github]);
	state.items = items;
	state.native.pending.mockReturnValue(
		JSON.stringify([pending('c9', 'github.com')])
	);
	await sync();
	expect(passkeysOf(items.items.get('GitHub')!.item)).toContain('c9');
	expect(state.native.dropPending).toHaveBeenCalledWith(['c9']);
	expect(state.native.store).toHaveBeenCalledTimes(1);
	const [json, identities] = state.native.store.mock.calls[0] as unknown as [
		string,
		string[][],
	];
	expect((JSON.parse(json) as { boot: string }).boot).toBe('time:1');
	expect(identities.map((i) => i[0])).toEqual(['c1', 'c9']);
	expect(state.native.clear).not.toHaveBeenCalled();
});

test('Face ID off: pending passkeys still reach the vault, the hand-over goes', async () => {
	const items = store([github]);
	state.items = items;
	state.biometric.enabled = false;
	state.native.pending.mockReturnValue(
		JSON.stringify([pending('c9', 'github.com')])
	);
	await sync();
	expect(passkeysOf(items.items.get('GitHub')!.item)).toContain('c9');
	expect(state.native.dropPending).toHaveBeenCalledWith(['c9']);
	expect(state.native.clear).toHaveBeenCalledTimes(1);
	expect(state.native.store).not.toHaveBeenCalled();
});

test('read-only or locked: nothing saved or dropped; locked keeps the hand-over', async () => {
	const items = store([github]);
	state.items = items;
	state.native.pending.mockReturnValue(
		JSON.stringify([pending('c9', 'github.com')])
	);
	state.compat.readOnly = true;
	await sync();
	expect(items.save).not.toHaveBeenCalled();
	expect(state.native.dropPending).not.toHaveBeenCalled();
	// The hand-over still follows the vault.
	expect(state.native.store).toHaveBeenCalledTimes(1);

	state.compat.readOnly = false;
	state.vault.status = 'locked';
	vi.clearAllMocks();
	await sync();
	expect(items.save).not.toHaveBeenCalled();
	expect(state.native.dropPending).not.toHaveBeenCalled();
	expect(state.native.store).not.toHaveBeenCalled();
	expect(state.native.clear).not.toHaveBeenCalled();
});

test('a failed save drops nothing', async () => {
	const items = store([github]);
	items.save.mockRejectedValueOnce(new Error('S-CF'));
	state.items = items;
	state.native.pending.mockReturnValue(
		JSON.stringify([pending('c9', 'github.com')])
	);
	await expect(sync()).rejects.toThrow('S-CF');
	expect(state.native.dropPending).not.toHaveBeenCalled();
	expect(state.native.store).not.toHaveBeenCalled();
});

test('the account going clears the hand-over and drops pending passkeys', async () => {
	startCredentials();
	state.native.pending.mockReturnValue(
		JSON.stringify([pending('c9', 'github.com')])
	);
	expect(state.gone).toHaveLength(1);
	await state.gone[0]();
	expect(state.native.clear).toHaveBeenCalledTimes(1);
	expect(state.native.dropPending).toHaveBeenCalledWith(['c9']);
});
