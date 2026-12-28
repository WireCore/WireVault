import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

// The fingerprint names the key's first byte, so each key shows its own.
const crypto = vi.hoisted(() => ({
	lockAll: vi.fn(),
	newItem: vi.fn(),
	validateItem: vi.fn(),
	fingerprint: vi.fn(),
}));
const vaultApi = vi.hoisted(() => ({
	listItemGrants: vi.fn(),
	updateItemGrant: vi.fn(),
	people: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({ listMembers: vi.fn() }));
const teamApi = vi.hoisted(() => ({ listTeamMembers: vi.fn() }));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...vaultApi,
}));
vi.mock('@wirevault/client/lib/orgApi', () => orgApi);
vi.mock('@wirevault/client/lib/teamApi', () => teamApi);
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import VaultView from '../../views/VaultView.vue';
import ShareItemDialog from './ShareItemDialog.vue';
import { visible } from './model';
import {
	useItemsStore,
	type DecryptedItem,
	type SharedInfo,
	type VaultInfo,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useTeamsStore } from '@wirevault/client/stores/teams';
import { useVaultStore } from '@wirevault/client/stores/vault';

// A public key (base64) whose first byte is `n`.
const keyOf = (n: number) => btoa(String.fromCharCode(n, 0, 0));
const note = (title: string): ItemJs => ({
	type: 'note',
	templateVersion: 1,
	title,
	sections: [{ id: 'main', label: null, fields: [] }],
});
const vaultInfo = (over: Partial<VaultInfo>): VaultInfo => ({
	id: 'v1',
	name: 'Private',
	role: 'manage',
	orgId: null,
	revision: 1,
	keyVersion: 1,
	keyStale: false,
	exposedAt: null,
	rotating: null,
	folders: [],
	foldersUnreadable: false,
	...over,
});
let n = 0;
function put(vaultId: string, title: string, over: object = {}) {
	const id = `00000000-0000-7000-8000-00000000${String(n++).padStart(4, '0')}`;
	const entry: DecryptedItem = {
		id,
		vaultId,
		revision: 2,
		item: note(title),
		deletedAt: null,
		updatedAt: '2026-01-01T00:00:00Z',
		...over,
	};
	useItemsStore().items.set(id, entry);
	return entry;
}
const sharedInfo = (over: Partial<SharedInfo> = {}): SharedInfo => ({
	role: 'read',
	orgId: 'o1',
	sharedBy: 'u2',
	sharer: { name: 'Bea', email: 'bea@x.y', publicKey: keyOf(9) },
	...over,
});
// An item of someone else's vault `vx`, shared with me.
function putShared(title: string, info: Partial<SharedInfo> = {}) {
	const entry = put('vx', title);
	useItemsStore().shared.set(entry.id, sharedInfo(info));
	return entry;
}
const setOrgs = (list: object[]) =>
	Object.defineProperty(useOrgsStore(), 'orgs', { value: list });

let mounted: ReturnType<typeof mount> | undefined;
const i18n = (locale = 'en') =>
	createI18n({ legacy: false, locale, messages: { en, de } });
async function mountVault(path = '/') {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: VaultView },
			{ path: '/items/:id', name: 'item', component: VaultView },
			...[
				'settings',
				'health',
				'transfer',
				'sends',
				'admin',
				'login',
				'unlock',
			].map((name) => ({ path: `/${name}`, name, component: stub })),
			{ path: '/orgs', component: stub },
		],
	});
	await router.push(path);
	mounted = mount(() => h(RouterView), {
		attachTo: document.body,
		global: { plugins: [router, i18n()] },
	});
	await flushPromises();
	return router;
}
const body = () => document.body;
const q = <T extends Element = HTMLElement>(sel: string) =>
	body().querySelector<T>(sel);
const qa = (sel: string) => [...body().querySelectorAll<HTMLElement>(sel)];
const click = async (sel: string) => {
	q(sel)!.click();
	await flushPromises();
};
const choose = async (sel: string, value: string) => {
	const select = q<HTMLSelectElement>(sel)!;
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
};
const titles = () =>
	qa('[data-testid=item-title]').map((e) => e.textContent.trim());
const navTo = async (label: string) => {
	qa('a')
		.find((a) => a.textContent.trim() === label)!
		.click();
	await flushPromises();
};

beforeEach(() => {
	n = 0;
	vi.resetAllMocks();
	crypto.fingerprint.mockImplementation(
		async (key: Uint8Array) => `fp-${key[0]}`
	);
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c', instanceRole: 'user' };
	useVaultStore().status = 'unlocked';
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1' }),
	];
	setOrgs([
		{
			id: 'o1',
			name: 'Acme',
			slug: 'acme',
			role: 'member',
			policy: { adminsSeeAllVaults: false },
			orgKey: null,
			membership: { memberId: 'm1', key: null },
			pendingKeyRequests: 0,
			status: 'ready',
		},
	]);
});
afterEach(() => {
	mounted?.unmount();
	mounted = undefined;
	document.body.innerHTML = '';
});

// --- "shared with me", search and the badge --------------------------------

test('"shared with me" lists only shared items, each with sharer, org or private, role and the sharer key fingerprint', async () => {
	put('v1', 'Mine');
	putShared('From Acme', { role: 'write' });
	putShared('From Ann', {
		orgId: null,
		sharer: { name: '', email: 'ann@x.y', publicKey: keyOf(7) },
	});
	await mountVault();
	await navTo(en.vault.filterShared);
	expect(titles()).toEqual(['From Acme', 'From Ann']);
	const [acme, ann] = qa('[data-testid=shared-origin]');
	expect(acme.textContent).toContain('Shared by Bea from Acme (write)');
	expect(acme.querySelector('[data-testid=fingerprint]')!.textContent).toBe(
		'fp-9'
	);
	expect(ann.textContent).toContain(
		'Shared by ann@x.y from a private vault (read)'
	);
	expect(ann.querySelector('[data-testid=fingerprint]')!.textContent).toBe(
		'fp-7'
	);
});

test('search finds shared items among the own ones with a "shared" badge; other lists show no origin', async () => {
	put('v1', 'Mail account');
	putShared('Mail server');
	put('v1', 'Bank');
	await mountVault();
	q('[data-testid=search-toggle]')!.click();
	await flushPromises();
	const search = q<HTMLInputElement>('input[type=search]')!;
	search.value = 'mail';
	search.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
	expect(titles()).toEqual(['Mail account', 'Mail server']);
	const badges = qa('[data-testid=item-shared]');
	expect(badges).toHaveLength(1);
	expect(badges[0].closest('a')!.textContent).toContain('Mail server');
	expect(badges[0].textContent).toContain(en.itemShare.badge);
	expect(q('[data-testid=shared-origin]')).toBeNull();
});

test('an item is listed once, through its vault, even if a grant shares it too', () => {
	const items = useItemsStore();
	const own = put('v2', 'Both');
	// The store keeps one entry per id; the sync leaves such grants out.
	const list = (kind: 'all' | 'shared') =>
		visible(
			items.items.values(),
			items.metas,
			[],
			{ kind },
			'',
			'name',
			undefined,
			items.shared
		).map((e) => e.id);
	expect(list('all')).toEqual([own.id]);
	expect(list('shared')).toEqual([]);
	items.shared.set(own.id, sharedInfo());
	expect(list('all')).toEqual([own.id]);
	expect(list('shared')).toEqual([own.id]);
});

// --- the item detail follows the role ----------------------------------------

test('a read share: no edit, trash, share, folder, favorite or upload; no history; the origin is there', async () => {
	const entry = putShared('Read me');
	await mountVault(`/items/${entry.id}`);
	const detail = q('[data-testid=item-detail]')!;
	expect(detail.querySelector('[data-testid=shared-origin]')).not.toBeNull();
	for (const id of [
		'edit',
		'item-more',
		'item-share',
		'item-folder',
		'item-favorite',
		'attachment-add',
	])
		expect(detail.querySelector(`[data-testid=${id}]`), id).toBeNull();
});

test('a write share opens in the normal editor with save; trash and share stay hidden', async () => {
	const entry = putShared('Write me', { role: 'write' });
	await mountVault(`/items/${entry.id}`);
	expect(q('[data-testid=item-more]')).toBeNull();
	expect(q('[data-testid=item-share]')).toBeNull();
	expect(q('[data-testid=item-favorite]')).toBeNull();
	// Attachments follow the role: a write grantee uploads.
	expect(q('[data-testid=attachment-add]')).not.toBeNull();
	await click('[data-testid=edit]');
	expect(q('[data-testid=save]')).not.toBeNull();
	expect(body().textContent).not.toContain(en.vault.readOnly);
});

test('"share item" shows for managers of the vault only, never for trashed items', async () => {
	useItemsStore().vaults.push(
		vaultInfo({ id: 'v3', name: 'Read', orgId: 'o1', role: 'write' })
	);
	const managed = put('v2', 'Managed');
	const written = put('v3', 'Written');
	const trashed = put('v2', 'Trashed', {
		deletedAt: '2026-01-02T00:00:00Z',
	});
	const router = await mountVault(`/items/${managed.id}`);
	expect(q('[data-testid=item-share]')).not.toBeNull();
	await router.push(`/items/${written.id}`);
	await flushPromises();
	expect(q('[data-testid=item-detail]')).not.toBeNull();
	expect(q('[data-testid=item-share]')).toBeNull();
	await router.push(`/items/${trashed.id}`);
	await flushPromises();
	expect(q('[data-testid=item-share]')).toBeNull();
});

test('the entry counts the people it is shared with, a team by its members, nobody twice; a click opens the dialog', async () => {
	const entry = put('v2', 'Org item');
	orgApi.listMembers.mockResolvedValue([]);
	useTeamsStore().teams = vi.fn(() => []);
	vaultApi.listItemGrants.mockResolvedValue([
		itemGrant('m2'),
		itemGrant('t1', { granteeType: 'team' }),
	]);
	// Me, m2 again and m3.
	teamApi.listTeamMembers.mockResolvedValue([
		{ memberId: 'm1', userId: 'u1' },
		{ memberId: 'm2', userId: 'u2' },
		{ memberId: 'm3', userId: 'u3' },
	]);
	await mountVault(`/items/${entry.id}`);
	const share = q('[data-testid=item-share]')!;
	expect(share.textContent.trim()).toBe('2');
	expect(share.getAttribute('aria-label')).toBe('Shared with 2 people');
	await click('[data-testid=item-share]');
	expect(q('[data-testid=item-share-role]')).not.toBeNull();
});

test('members of a team that may not be listed: no number, sharing still opens', async () => {
	const entry = put('v2', 'Org item');
	vaultApi.listItemGrants.mockResolvedValue([
		itemGrant('t1', { granteeType: 'team' }),
	]);
	teamApi.listTeamMembers.mockRejectedValue(new Error('A-NATR'));
	await mountVault(`/items/${entry.id}`);
	const share = q('[data-testid=item-share]')!;
	expect(share.textContent.trim()).toBe('');
	expect(share.getAttribute('aria-label')).toBe(en.itemShare.button);
});

test('an item waiting for its new key shows the rotation status to managers', async () => {
	const entry = put('v2', 'Stale');
	useItemsStore().staleItems.add(entry.id);
	await mountVault(`/items/${entry.id}`);
	expect(q('[data-testid=rotation-status]')!.textContent).toBe(
		en.rotation.pending
	);
});

// --- the share dialog ----------------------------------------------------------

const member = (id: string, keyId: number | null, over: object = {}) => ({
	memberId: id,
	userId: `u-${id}`,
	name: `Name ${id}`,
	email: `${id}@x.y`,
	role: 'member',
	joinedAt: '2026-01-01T00:00:00Z',
	key: keyId === null ? null : { keyId, publicKey: keyOf(keyId * 10) },
	orgKeyGranted: false,
	recovery: false,
	service: false,
	serviceKind: null,
	...over,
});
const teamOf = (id: string, over: object = {}) => ({
	id,
	name: `Team ${id}`,
	kind: 'custom',
	isMember: true,
	key: { keyId: 1, publicKey: keyOf(50), stale: false, grant: null },
	orgId: 'o1',
	status: 'ready',
	...over,
});
const itemGrant = (granteeId: string, over: object = {}) => ({
	id: `g-${granteeId}`,
	granteeType: 'member',
	granteeId,
	granteeKeyId: 1,
	name: `Name ${granteeId}`,
	email: `${granteeId}@x.y`,
	role: 'read',
	keyVersion: 1,
	createdBy: 'u1',
	createdAt: '2026-01-01T00:00:00Z',
	...over,
});

async function mountDialog(entry: DecryptedItem) {
	mounted = mount(ShareItemDialog, {
		attachTo: document.body,
		props: { entry, open: true },
		global: { plugins: [i18n()] },
	});
	await flushPromises();
}

test('an org item: grants with the fingerprint of the key they are wrapped to; members (not me, no service accounts) and teams with a key as recipients', async () => {
	const entry = put('v2', 'Org item');
	vaultApi.listItemGrants.mockResolvedValue([
		itemGrant('m2', { role: 'write' }),
		// Wrapped to an older key than the member list has now.
		itemGrant('m3'),
		itemGrant('t1', { granteeType: 'team', name: 'Team t1', email: null }),
	]);
	orgApi.listMembers.mockResolvedValue([
		member('m1', 1, { userId: 'u1' }),
		member('m2', 1),
		member('m3', 2),
		member('m4', 3),
		member('m5', null),
		member('s1', 1, { service: true, serviceKind: 'automation' }),
	]);
	useTeamsStore().teams = vi.fn(() => [
		teamOf('t1'),
		teamOf('t2'),
		teamOf('t3', { key: { keyId: 1, publicKey: keyOf(1), stale: true } }),
		teamOf('t4', { key: null }),
	]) as never;
	await mountDialog(entry);
	expect(vaultApi.listItemGrants).toHaveBeenCalledWith(entry.id);
	expect(orgApi.listMembers).toHaveBeenCalledWith('o1');
	expect(vaultApi.people).not.toHaveBeenCalled();
	const fp = (sel: string) =>
		q(`${sel} [data-testid=fingerprint]`)!.textContent;
	expect(fp('[data-testid=item-grant-m2]')).toBe('fp-10');
	// A changed key is a warning, never a bare dash (see the next test).
	expect(
		q('[data-testid=item-grant-m3] [data-testid=item-grant-key-changed]')
	).not.toBeNull();
	expect(fp('[data-testid=item-grant-t1]')).toBe('fp-50');
	expect(
		q<HTMLSelectElement>(
			'[data-testid=item-grant-m2] [data-testid=item-grant-role]'
		)!.value
	).toBe('write');
	expect(
		qa('[data-testid^=item-candidate-]').map((e) => e.dataset.testid)
	).toEqual(['item-candidate-m4', 'item-candidate-m5', 'item-candidate-t2']);
	expect(fp('[data-testid=item-candidate-m4]')).toBe('fp-30');
	expect(
		q<HTMLButtonElement>('[data-testid=item-candidate-m5] button')!.disabled
	).toBe(true);
});

test('a grant whose key changed warns instead of showing a fingerprint; a grantee without a listed key shows none', async () => {
	const entry = put('v2', 'Org item');
	vaultApi.listItemGrants.mockResolvedValue([
		itemGrant('m2'),
		itemGrant('m3'),
		itemGrant('m6'),
	]);
	orgApi.listMembers.mockResolvedValue([
		member('m2', 1),
		member('m3', 2),
		member('m6', null),
	]);
	useTeamsStore().teams = vi.fn(() => []);
	await mountDialog(entry);
	const changed = (id: string) =>
		q(
			`[data-testid=item-grant-${id}] [data-testid=item-grant-key-changed]`
		);
	const fp = (id: string) =>
		q(`[data-testid=item-grant-${id}] [data-testid=fingerprint]`)
			?.textContent;
	expect(changed('m2')).toBeNull();
	expect(fp('m2')).toBe('fp-10');
	expect(changed('m3')!.textContent).toContain(en.itemShare.keyChanged);
	expect(fp('m3')).toBeUndefined();
	expect(changed('m6')).toBeNull();
	expect(fp('m6')).toBe('–');
	// Each row's buttons name their person for screen readers.
	expect(
		q(
			'[data-testid=item-grant-m2] [data-testid=item-grant-remove]'
		)!.getAttribute('aria-label')
	).toBe('Revoke access for Name m2 (m2@x.y)');
});

test('a private item offers the people of my orgs and shares through the store with the chosen role', async () => {
	const entry = put('v1', 'Private item');
	vaultApi.listItemGrants
		.mockResolvedValueOnce([])
		.mockResolvedValueOnce([itemGrant('u7', { granteeType: 'user' })]);
	vaultApi.people.mockResolvedValue([
		{
			userId: 'u7',
			name: 'Seven',
			email: '7@x.y',
			key: { keyId: 1, publicKey: keyOf(70) },
		},
	]);
	const share = vi
		.spyOn(useItemsStore(), 'shareItem')
		.mockResolvedValue({} as never);
	await mountDialog(entry);
	expect(orgApi.listMembers).not.toHaveBeenCalled();
	expect(
		q('[data-testid=item-candidate-u7] [data-testid=fingerprint]')!
			.textContent
	).toBe('fp-70');
	expect(
		q('[data-testid=item-candidate-u7] button')!.getAttribute('aria-label')
	).toBe('Share with Seven (7@x.y)');
	await choose('[data-testid=item-share-role]', 'write');
	await click('[data-testid=item-candidate-u7] button');
	expect(share).toHaveBeenCalledWith(
		entry.id,
		{ granteeType: 'user', granteeId: 'u7' },
		'write'
	);
	expect(q('[data-testid=item-grant-u7]')!.textContent).toContain('fp-70');
	expect(q('[data-testid=item-candidate-u7]')).toBeNull();
});

test('changing a role patches the grant; a refused share shows its error', async () => {
	const entry = put('v2', 'Org item');
	vaultApi.listItemGrants.mockResolvedValue([itemGrant('m2')]);
	orgApi.listMembers.mockResolvedValue([member('m2', 1), member('m4', 1)]);
	useTeamsStore().teams = vi.fn(() => []);
	vaultApi.updateItemGrant.mockResolvedValue(undefined);
	vi.spyOn(useItemsStore(), 'shareItem').mockRejectedValue(
		Object.assign(new Error('IG-RCP'), { code: 'IG-RCP', status: 404 })
	);
	await mountDialog(entry);
	await choose(
		'[data-testid=item-grant-m2] [data-testid=item-grant-role]',
		'write'
	);
	expect(vaultApi.updateItemGrant).toHaveBeenCalledWith(
		entry.id,
		'g-m2',
		'write'
	);
	await click('[data-testid=item-candidate-m4] button');
	expect(q('[data-testid=item-share-error]')!.textContent).toContain(
		en.errors['IG-RCP']
	);
});

test('revoking asks first and says the item gets a new key and what was seen may be known', async () => {
	const entry = put('v2', 'Org item');
	vaultApi.listItemGrants.mockResolvedValue([itemGrant('m2')]);
	orgApi.listMembers.mockResolvedValue([member('m2', 1)]);
	useTeamsStore().teams = vi.fn(() => []);
	const revoke = vi
		.spyOn(useItemsStore(), 'revokeItemGrant')
		.mockResolvedValue();
	await mountDialog(entry);
	ui.confirm.mockResolvedValueOnce(false);
	await click('[data-testid=item-grant-m2] [data-testid=item-grant-remove]');
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			title: en.itemShare.revokeTitle,
			description: en.itemShare.revokeBody.replace(
				'{name}',
				'Name m2 (m2@x.y)'
			),
		})
	);
	expect(revoke).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await click('[data-testid=item-grant-m2] [data-testid=item-grant-remove]');
	expect(revoke).toHaveBeenCalledWith(entry.id, 'g-m2');
});

test('the item sharing texts exist in en and de', () => {
	for (const messages of [en, de]) {
		expect(messages.vault.filterShared).toBeTruthy();
		expect(Object.keys(messages.itemShare).sort()).toEqual(
			Object.keys(en.itemShare).sort()
		);
		for (const code of ['IG-RCP', 'IG-LIM', 'SHARE_RECIPIENT'])
			expect(messages.errors[code as 'IG-RCP']).toBeTruthy();
	}
	expect(de.vault.filterShared).toBe('Mit mir geteilt');
});
