import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import type { ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

const crypto = vi.hoisted(() => ({
	lockAll: vi.fn().mockResolvedValue(undefined),
	newItem: vi.fn(),
	validateItem: vi.fn(),
	fingerprint: vi.fn(async () => 'aaaa bbbb cccc dddd eeee ffff 0000 1111'),
}));
const vaultApi = vi.hoisted(() => ({
	listGrants: vi.fn(),
	updateGrant: vi.fn(),
	revokeGrant: vi.fn(),
	purgeItem: vi.fn(),
}));
const orgApi = vi.hoisted(() => ({ listMembers: vi.fn() }));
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
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import VaultView from '../../views/VaultView.vue';
import ItemEditor from './ItemEditor.vue';
import ShareDialog from './ShareDialog.vue';
import {
	useItemsStore,
	type DecryptedItem,
	type VaultInfo,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useNavStore } from '../layout/nav';
import { useRotationStore } from '@wirevault/client/stores/rotation';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useTeamsStore } from '@wirevault/client/stores/teams';
import { useVaultStore } from '@wirevault/client/stores/vault';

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
function put(vaultId: string, title: string) {
	const id = `00000000-0000-7000-8000-00000000${String(n++).padStart(4, '0')}`;
	const entry: DecryptedItem = {
		id,
		vaultId,
		revision: 2,
		item: note(title),
		deletedAt: null,
		updatedAt: '2026-01-01T00:00:00Z',
	};
	useItemsStore().items.set(id, entry);
	return entry;
}
const orgInfo = (id: string, over: object = {}) => ({
	id,
	name: `Org ${id}`,
	slug: id,
	role: 'member',
	policy: { adminsSeeAllVaults: false },
	orgKey: { keyId: 1, publicKey: 'AAAA', stale: false, grant: null },
	membership: {
		memberId: `m-${id}`,
		key: { keyId: 1, publicKey: 'BBBB', privateWrap: 'w' },
	},
	pendingKeyRequests: 0,
	status: 'ready',
	...over,
});
const setOrgs = (list: object[]) =>
	Object.defineProperty(useOrgsStore(), 'orgs', { value: list });

let mounted: ReturnType<typeof mount> | undefined;
const i18n = (locale = 'en') =>
	createI18n({ legacy: false, locale, messages: { en, de } });
async function mountVault() {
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
				'connect-extension',
			].map((name) => ({ path: `/${name}`, name, component: stub })),
			{ path: '/orgs', component: stub },
		],
	});
	await router.push('/');
	mounted = mount(() => h(RouterView), {
		attachTo: document.body,
		global: { plugins: [router, i18n()] },
	});
	await flushPromises();
	return { wrapper: mounted, router };
}
const body = () => document.body;
const q = <T extends Element = HTMLElement>(sel: string) =>
	body().querySelector<T>(sel);
const qa = (sel: string) => [...body().querySelectorAll<HTMLElement>(sel)];
const click = async (sel: string) => {
	q(sel)!.click();
	await flushPromises();
};
const openHistory = async () => {
	await click('[data-testid=item-more]');
	qa('[role=menuitem]')
		.find((e) => e.textContent.includes(en.organize.history))!
		.click();
	await flushPromises();
};
const trashOffered = async () => {
	const more = q('[data-testid=item-more]');
	if (!more) return false;
	await click('[data-testid=item-more]');
	const offered = [...document.body.querySelectorAll('[role=menuitem]')].some(
		(e) => e.textContent.includes(en.organize.moveToTrash)
	);
	more.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
	);
	await flushPromises();
	return offered;
};
// The list's "more" menu: its entries, or a click on one.
const menuValues = async () => {
	await click('[data-testid=list-more]');
	// The last one: a menu closed just before may still be fading out.
	const menu = [...document.body.querySelectorAll('[role=menu]')].at(-1)!;
	const values = [
		...menu.querySelectorAll<HTMLElement>('[role=menuitem]'),
	].map((e) => e.dataset.value);
	q('[data-testid=list-more]')!.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
	);
	await flushPromises();
	return values;
};
const vaultAction = async (value: string) => {
	await click('[data-testid=list-more]');
	await click(`[role=menuitem][data-value=${value}]`);
};
const type = async (sel: string, value: string) => {
	const input =
		q<HTMLInputElement>(`${sel} input`) ?? q<HTMLInputElement>(sel)!;
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
};
const choose = async (sel: string, value: string) => {
	const select = q<HTMLSelectElement>(sel)!;
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
};
const newItem = async (type: string) => {
	await click('[data-testid=new-item]');
	await click(`[data-testid="type-${type}"]`);
};
const titles = () =>
	qa('[data-testid=item-title]').map((e) => e.textContent.trim());
const apiError = (code: string, body: unknown = null) =>
	Object.assign(new Error(code), { code, status: 409, body });

beforeEach(() => {
	n = 0;
	vi.resetAllMocks();
	crypto.fingerprint.mockResolvedValue(
		'aaaa bbbb cccc dddd eeee ffff 0000 1111'
	);
	crypto.lockAll.mockResolvedValue(undefined);
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c', instanceRole: 'user' };
	useVaultStore().status = 'unlocked';
	useItemsStore().vaults = [vaultInfo({})];
});
afterEach(() => {
	mounted?.unmount();
	mounted = undefined;
	document.body.innerHTML = '';
});

// --- sidebar -------------------------------------------------------------

test('an organisation shows the entries of all its vaults and takes new ones', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Read', orgId: 'o1', role: 'read' }),
		vaultInfo({ id: 'v3', name: 'Team', orgId: 'o1', role: 'write' }),
		vaultInfo({ id: 'v4', name: 'Else', orgId: 'o2' }),
	];
	setOrgs([orgInfo('o1'), orgInfo('o2')]);
	put('v1', 'mine');
	put('v2', 'b');
	put('v3', 'a');
	put('v4', 'else');
	crypto.newItem.mockResolvedValue(note(''));
	await mountVault();
	await click('[data-testid=filter-org-o1]');
	expect(titles()).toEqual(['a', 'b']);
	expect(q('h1')!.textContent).toContain('Org o1');
	expect(q('[data-testid=filter-org-o1]')!.getAttribute('aria-pressed')).toBe(
		'true'
	);
	// A new entry goes to a vault of the org that takes it, not the private one.
	await newItem('note');
	expect(q<HTMLSelectElement>('[data-testid=editor-vault]')!.value).toBe(
		'v3'
	);
});

test('the type filter works within a vault and is cleared at its chip', async () => {
	put('v1', 'note');
	const login = put('v1', 'login');
	login.item.type = 'login';
	await mountVault();
	await click('[data-testid=vault-v1]');
	await click('[data-testid=filter-type]');
	qa('[data-testid=filter-type-option]')
		.find((e) => e.textContent.trim() === en.templates.login.name)!
		.click();
	await flushPromises();
	expect(titles()).toEqual(['login']);
	expect(q('h1')!.textContent).toContain('Private');
	await click('[data-testid=filter-type-clear]');
	expect(titles()).toEqual(['login', 'note']);
});

test('the sidebar groups readable vaults by organisation; waiting orgs show their hint instead', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1', role: 'write' }),
	];
	setOrgs([
		orgInfo('o1'),
		orgInfo('o2', { role: 'admin', status: 'waiting-org-key' }),
		orgInfo('o3', { orgKey: null }),
		orgInfo('o4', {
			status: 'needs-membership-key',
			membership: { memberId: 'm', key: null },
		}),
	]);
	await mountVault();
	expect(q('[data-testid=group-private]')!.textContent).toContain('Private');
	expect(q('[data-testid=group-o1]')!.textContent).toContain('Team');
	expect(q('[data-testid=group-o1]')!.textContent).not.toContain('Private');
	expect(q('[data-testid=vault-new-o1]')).not.toBeNull();
	expect(q('[data-testid=group-o2]')!.textContent).toContain(
		en.orgs.wait['waiting-org-key']
	);
	expect(q('[data-testid=group-o3]')!.textContent).toContain(
		en.orgs.noOrgKey
	);
	expect(q('[data-testid=group-o4]')!.textContent).toContain(
		en.orgs.wait['needs-membership-key']
	);
	// The server lets any member with a membership key create an org vault
	// once the org has keys: also an admin still waiting for the org key.
	expect(q('[data-testid=vault-new-o2]')).not.toBeNull();
	for (const id of ['o3', 'o4'])
		expect(q(`[data-testid=vault-new-${id}]`)).toBeNull();
});

test('"create vault" shows exactly when the server allows it: any role of a managed org, not while suspended', async () => {
	const managed = (suspended: boolean) => ({
		wirecloud: { managed: true, suspended, limits: {} },
	});
	setOrgs([
		orgInfo('o1', { role: 'member', ...managed(false) }),
		orgInfo('o2', { role: 'owner', ...managed(true) }),
	]);
	await mountVault();
	expect(q('[data-testid=vault-new-o1]')).not.toBeNull();
	expect(q('[data-testid=vault-new-o2]')).toBeNull();
});

test('choosing a vault shows only its items; "create vault" makes an org vault', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1', role: 'write' }),
	];
	setOrgs([orgInfo('o1')]);
	put('v1', 'Mine');
	put('v2', 'Shared');
	const create = vi
		.spyOn(useItemsStore(), 'createVault')
		.mockImplementation(async (name) => {
			useItemsStore().vaults.push(
				vaultInfo({ id: 'v9', name, orgId: 'o1' })
			);
			return 'v9';
		});
	await mountVault();
	expect(titles().sort()).toEqual(['Mine', 'Shared']);
	await click('[data-testid=vault-v2]');
	expect(titles()).toEqual(['Shared']);

	await click('[data-testid=vault-new-o1]');
	await type('[data-testid=vault-name]', ' Fresh ');
	await click('[data-testid=vault-submit]');
	expect(create).toHaveBeenCalledWith('Fresh', 'o1', null);
	// It opens right away.
	expect(q('h1')!.textContent).toContain('Fresh');
	expect(titles()).toEqual([]);
	expect(body().textContent).toContain(en.vault.vaultEmptyTitle);
});

test('a failed vault creation shows the error and keeps the dialog', async () => {
	setOrgs([orgInfo('o1')]);
	vi.spyOn(useItemsStore(), 'createVault').mockRejectedValue(
		apiError('O-NK')
	);
	await mountVault();
	await click('[data-testid=vault-new-o1]');
	await type('[data-testid=vault-name]', 'Fresh');
	await click('[data-testid=vault-submit]');
	expect(q('[data-testid=vault-error]')!.textContent).toContain(
		en.errors['O-NK']
	);
});

// --- roles ---------------------------------------------------------------

test.each([
	['read', false, false],
	['write', true, false],
	['manage', true, true],
])(
	'role %s: item actions %s, vault management %s',
	async (role, writes, manages) => {
		useItemsStore().vaults = [
			vaultInfo({}),
			vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1', role }),
		];
		setOrgs([orgInfo('o1')]);
		const entry = put('v2', 'Shared');
		const { router } = await mountVault();
		await click('[data-testid=vault-v2]');
		await router.push({ name: 'item', params: { id: entry.id } });
		await flushPromises();
		expect(q('[data-testid=edit]') !== null).toBe(writes);
		// The trash entry of the "more" menu follows the write right.
		expect(await trashOffered()).toBe(writes);
		// Readers may still look at the history, but not restore from it.
		vi.spyOn(useItemsStore(), 'history').mockResolvedValue([]);
		await openHistory();
		expect(q('[data-testid=history-restore]') !== null).toBe(writes);
		expect(await menuValues()).toEqual(
			manages
				? ['level.new', 'edit', 'share', 'pick', 'delete']
				: writes
					? ['level.new', 'pick']
					: ['pick']
		);
		// The org under the title; a vault to read only says so.
		const info = q('[data-testid=vault-info]')!.textContent;
		expect(info).toContain('Org o1');
		expect(info.includes(en.vault.onlyRead)).toBe(!writes);
	}
);

test('the path above an entry opens its org or vault; in a vault the rows do not name it', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1' }),
	];
	setOrgs([orgInfo('o1')]);
	const entry = put('v2', 'Shared');
	const { router } = await mountVault();
	await router.push({ name: 'item', params: { id: entry.id } });
	await flushPromises();
	expect(q('[data-testid=item-vault]')!.textContent).toBe('Team');
	const path = () => [
		...body().querySelectorAll<HTMLElement>(
			'[data-testid=item-path] button'
		),
	];
	path()[1].click();
	await flushPromises();
	expect(useNavStore().filter).toEqual({ kind: 'vault', value: 'v2' });
	expect(q('[data-testid=item-vault]')).toBeNull();
	path()[0].click();
	await flushPromises();
	expect(useNavStore().filter).toEqual({ kind: 'org', value: 'o1' });
});

test('the editor of a read-only vault has no save button', async () => {
	useItemsStore().vaults = [
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1', role: 'read' }),
	];
	const entry = put('v2', 'Shared');
	mounted = mount(ItemEditor, {
		attachTo: document.body,
		props: { entry },
		global: { plugins: [i18n()] },
	});
	await flushPromises();
	expect(q('[data-testid=save]')).toBeNull();
	expect(body().textContent).toContain(en.vault.readOnly);
});

test('new items go to the chosen vault if it allows writing, else to a writable one', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1', role: 'write' }),
		vaultInfo({ id: 'v3', name: 'Look', orgId: 'o1', role: 'read' }),
	];
	setOrgs([orgInfo('o1')]);
	const create = vi.spyOn(useItemsStore(), 'create').mockResolvedValue({
		id: 'd',
		vaultId: 'x',
		revision: 0,
		item: note(''),
		deletedAt: null,
		updatedAt: '',
	});
	await mountVault();
	await click('[data-testid=vault-v2]');
	await newItem('note');
	expect(create).toHaveBeenLastCalledWith('note', 'v2');
	await click('[data-testid=vault-v3]');
	await newItem('note');
	expect(create).toHaveBeenLastCalledWith('note', 'v1');
});

test('a stale vault key shows "rotation recommended" with its explanation', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1', keyStale: true }),
	];
	setOrgs([orgInfo('o1')]);
	await mountVault();
	await click('[data-testid=vault-v2]');
	const hint = q('[data-testid=vault-stale]')!.textContent;
	expect(hint).toContain(en.vault.rotationRecommended);
	expect(hint).toContain(en.vault.rotationBody);
	await click('[data-testid=vault-v1]');
	expect(q('[data-testid=vault-stale]')).toBeNull();
});

test('renaming and deleting an org vault go through the store', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1' }),
	];
	setOrgs([orgInfo('o1')]);
	const rename = vi.spyOn(useItemsStore(), 'updateVault').mockResolvedValue();
	const del = vi.spyOn(useItemsStore(), 'deleteVault').mockResolvedValue();
	await mountVault();
	await click('[data-testid=vault-v2]');
	await vaultAction('edit');
	expect(
		q<HTMLInputElement>(
			'[data-testid=vault-name] input, input[data-testid=vault-name]'
		)!.value
	).toBe('Team');
	await type('[data-testid=vault-name]', 'Crew');
	await click('[data-testid=vault-submit]');
	expect(rename).toHaveBeenCalledWith('v2', { name: 'Crew' });
	ui.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
	await vaultAction('delete');
	expect(del).not.toHaveBeenCalled();
	await vaultAction('delete');
	expect(del).toHaveBeenCalledWith('v2');
});

test('the picture of a vault is changed and removed; a private vault keeps its name', async () => {
	const png = 'data:image/png;base64,AAAA';
	useItemsStore().vaults = [vaultInfo({ icon: png })];
	const update = vi.spyOn(useItemsStore(), 'updateVault').mockResolvedValue();
	await mountVault();
	await click('[data-testid=vault-v1]');
	expect(q<HTMLImageElement>('[data-testid=vault-v1] img')!.src).toBe(png);
	await vaultAction('edit');
	expect(q('[data-testid=vault-name]')).toBeNull();
	await click('[data-testid=vault-icon-remove]');
	await click('[data-testid=vault-submit]');
	expect(update).toHaveBeenCalledWith('v1', { icon: null });
});

// --- share dialog ----------------------------------------------------------

const member = (id: string, key: boolean, over: object = {}) => ({
	memberId: id,
	userId: `user-${id}`,
	name: `Name ${id}`,
	email: `${id}@x.y`,
	role: 'member',
	joinedAt: '2026-01-01T00:00:00Z',
	key: key ? { keyId: 1, publicKey: 'CCCC' } : null,
	orgKeyGranted: false,
	...over,
});
const grantOf = (id: string, role: string) => ({
	id: `g-${id}`,
	granteeType: 'member',
	memberId: id,
	name: `Name ${id}`,
	email: `${id}@x.y`,
	role,
	keyVersion: 1,
});

async function mountShare(policy = false) {
	useItemsStore().vaults = [
		vaultInfo({ id: 'v2', name: 'Team', orgId: 'o1' }),
		vaultInfo({ id: 'v3', name: 'Other', orgId: 'o1' }),
	];
	setOrgs([orgInfo('o1', { policy: { adminsSeeAllVaults: policy } })]);
	vi.spyOn(useItemsStore(), 'load').mockResolvedValue();
	mounted = mount(ShareDialog, {
		attachTo: document.body,
		props: { vaultId: 'v2', open: true },
		global: { plugins: [i18n()] },
	});
	await flushPromises();
	return mounted;
}

test('the share dialog lists grants, offers members with fingerprints and greys out those without a key', async () => {
	vaultApi.listGrants.mockResolvedValue([
		grantOf('m1', 'write'),
		{ id: 'g-org', granteeType: 'org', role: 'manage', keyVersion: 1 },
	]);
	orgApi.listMembers.mockResolvedValue([
		member('m1', true),
		member('m2', true),
		member('m3', false),
	]);
	await mountShare(true);
	expect(vaultApi.listGrants).toHaveBeenCalledWith('v2');
	expect(orgApi.listMembers).toHaveBeenCalledWith('o1');
	expect(q('[data-testid=grant-m1]')).not.toBeNull();
	// m1 has access already: not offered again.
	expect(q('[data-testid=candidate-m1]')).toBeNull();
	expect(
		q('[data-testid=candidate-m2] [data-testid=fingerprint]')!.textContent
	).toContain('aaaa bbbb');
	const waiting = q('[data-testid=candidate-m3]')!;
	expect(waiting.textContent).toContain(en.vault.share.noKey);
	expect(waiting.querySelector('button')!.disabled).toBe(true);
	expect(q('[data-testid=share-admins]')!.textContent).toContain(
		en.vault.share.adminsSee
	);
});

test('without D36 there is no admins hint', async () => {
	vaultApi.listGrants.mockResolvedValue([]);
	orgApi.listMembers.mockResolvedValue([]);
	await mountShare(false);
	expect(q('[data-testid=share-admins]')).toBeNull();
});

test('adding a member grants with the chosen role and reloads the list', async () => {
	vaultApi.listGrants
		.mockResolvedValueOnce([])
		.mockResolvedValueOnce([grantOf('m2', 'write')]);
	orgApi.listMembers.mockResolvedValue([member('m2', true)]);
	const grant = vi
		.spyOn(useItemsStore(), 'grant')
		.mockResolvedValue({} as never);
	await mountShare();
	await choose('[data-testid=share-role]', 'write');
	await click('[data-testid=candidate-m2] button');
	expect(grant).toHaveBeenCalledWith('v2', 'm2', 'write');
	expect(vaultApi.listGrants).toHaveBeenCalledTimes(2);
	expect(q('[data-testid=grant-m2]')).not.toBeNull();
	expect(q('[data-testid=candidate-m2]')).toBeNull();
});

test('service accounts are marked read-only rows and only get read access', async () => {
	vaultApi.listGrants.mockResolvedValue([
		grantOf('m1', 'write'),
		grantOf('s2', 'read'),
	]);
	orgApi.listMembers.mockResolvedValue([
		member('m1', true),
		member('s1', true, { service: true, serviceKind: 'automation' }),
		member('s2', true, { service: true, serviceKind: 'automation' }),
		member('p1', true, { service: true, serviceKind: 'provisioner' }),
	]);
	const grant = vi
		.spyOn(useItemsStore(), 'grant')
		.mockResolvedValue({} as never);
	await mountShare();
	expect(de.vault.share.serviceLine).toBe('Service-Konto, kann nur lesen');
	// The granted account and the candidate say so and cannot be set to more.
	for (const id of ['grant-s2', 'candidate-s1']) {
		const row = q(`[data-testid=${id}]`)!;
		expect(row.textContent).toContain(en.vault.share.serviceLine);
		for (const select of row.querySelectorAll('select')) {
			expect(select.disabled).toBe(true);
			expect(select.value).toBe('read');
		}
	}
	expect(q('[data-testid=grant-m1]')!.textContent).not.toContain(
		en.vault.share.serviceLine
	);
	// A provisioner is no automation account: it stays a plain candidate.
	expect(q('[data-testid=candidate-p1]')!.textContent).not.toContain(
		en.vault.share.serviceLine
	);
	// Whatever the role picker for people says, the account gets `read`.
	await choose('[data-testid=share-role]', 'manage');
	await click('[data-testid=candidate-s1] button');
	expect(grant).toHaveBeenCalledWith('v2', 's1', 'read');
});

test.each([
	['M-NK', en.errors['M-NK']],
	['G-EX', en.errors['G-EX']],
])(
	'adding a member: %s is shown and the list is reloaded',
	async (code, text) => {
		vaultApi.listGrants.mockResolvedValue([]);
		orgApi.listMembers.mockResolvedValue([member('m2', true)]);
		vi.spyOn(useItemsStore(), 'grant').mockRejectedValue(apiError(code));
		await mountShare();
		await click('[data-testid=candidate-m2] button');
		expect(q('[data-testid=share-error]')!.textContent).toContain(text);
		expect(vaultApi.listGrants).toHaveBeenCalledTimes(2);
	}
);

test('changing a role and removing a grant re-read the list', async () => {
	vaultApi.listGrants.mockResolvedValue([grantOf('m1', 'read')]);
	orgApi.listMembers.mockResolvedValue([member('m1', true)]);
	vaultApi.updateGrant.mockResolvedValue(undefined);
	vaultApi.revokeGrant.mockResolvedValue(undefined);
	await mountShare();
	await choose('[data-testid=grant-m1] [data-testid=grant-role]', 'manage');
	expect(vaultApi.updateGrant).toHaveBeenCalledWith('v2', 'g-m1', 'manage');
	expect(vaultApi.listGrants).toHaveBeenCalledTimes(2);
	await click('[data-testid=grant-m1] [data-testid=grant-remove]');
	expect(vaultApi.revokeGrant).toHaveBeenCalledWith('v2', 'g-m1');
	expect(vaultApi.listGrants).toHaveBeenCalledTimes(3);
});

test('removing a grant syncs afterwards, so the stale vault key starts its rotation', async () => {
	vaultApi.listGrants.mockResolvedValue([grantOf('m1', 'read')]);
	orgApi.listMembers.mockResolvedValue([member('m1', true)]);
	vaultApi.revokeGrant.mockResolvedValue(undefined);
	await mountShare();
	const load = vi.mocked(useItemsStore().load);
	expect(load).not.toHaveBeenCalled();
	await click('[data-testid=grant-m1] [data-testid=grant-remove]');
	expect(load).toHaveBeenCalledOnce();
	expect(vaultApi.revokeGrant.mock.invocationCallOrder[0]).toBeLessThan(
		load.mock.invocationCallOrder[0]
	);
});

test('a failed sync after removing a grant says so, not that the removal failed', async () => {
	vaultApi.listGrants.mockResolvedValue([grantOf('m1', 'read')]);
	orgApi.listMembers.mockResolvedValue([member('m1', true)]);
	vaultApi.revokeGrant.mockResolvedValue(undefined);
	await mountShare();
	vi.mocked(useItemsStore().load).mockRejectedValueOnce(new Error('offline'));
	await click('[data-testid=grant-m1] [data-testid=grant-remove]');
	expect(vaultApi.revokeGrant).toHaveBeenCalledOnce();
	expect(q('[data-testid=share-error]')!.textContent).toContain(
		en.errors.REVOKE_SYNC_FAILED
	);
});

test('O-LM on removing the last manager names the vault', async () => {
	vaultApi.listGrants.mockResolvedValue([grantOf('m1', 'manage')]);
	orgApi.listMembers.mockResolvedValue([member('m1', true)]);
	vaultApi.revokeGrant.mockRejectedValue(
		apiError('O-LM', { vaultIds: ['v3'] })
	);
	await mountShare();
	await click('[data-testid=grant-m1] [data-testid=grant-remove]');
	const text = q('[data-testid=share-error]')!.textContent;
	expect(text).toContain('Other');
	expect(text).not.toContain(en.errors.generic);
});

test('the new vault texts exist in en and de', () => {
	const flat = (o: object, p = ''): string[] =>
		Object.entries(o).flatMap(([k, v]) =>
			typeof v === 'object'
				? flat(v as object, `${p}${k}.`)
				: [`${p}${k}`]
		);
	expect(flat(de.vault).sort()).toEqual(flat(en.vault).sort());
});

test('empty trash purges only items of vaults with write access, and is hidden when none remains', async () => {
	useItemsStore().vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Look', orgId: 'o1', role: 'read' }),
	];
	setOrgs([orgInfo('o1')]);
	const mine = put('v1', 'Mine');
	const theirs = put('v2', 'Theirs');
	for (const e of [mine, theirs]) e.deletedAt = '2026-02-01T00:00:00Z';
	const purge = vaultApi.purgeItem.mockResolvedValue({ revision: 3 });
	ui.confirm.mockResolvedValue(true);
	await mountVault();
	await click('[data-testid=vault-v1]');
	await click('a[href="#trash:"]');
	expect(q('[data-testid=empty-trash]')).not.toBeNull();
	await click('[data-testid=empty-trash]');
	expect(purge.mock.calls).toEqual([[mine.id, 2]]);
	expect(q('[data-testid=action-error]')).toBeNull();
});

test('lowering or removing your own grant asks first', async () => {
	vaultApi.listGrants.mockResolvedValue([grantOf('m1', 'manage')]);
	orgApi.listMembers.mockResolvedValue([
		member('m1', true, { userId: 'u1' }),
	]);
	vaultApi.updateGrant.mockResolvedValue(undefined);
	vaultApi.revokeGrant.mockResolvedValue(undefined);
	await mountShare();
	ui.confirm.mockResolvedValueOnce(false);
	await choose('[data-testid=grant-m1] [data-testid=grant-role]', 'read');
	expect(vaultApi.updateGrant).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(false);
	await click('[data-testid=grant-m1] [data-testid=grant-remove]');
	expect(vaultApi.revokeGrant).not.toHaveBeenCalled();
	ui.confirm.mockResolvedValueOnce(true);
	await click('[data-testid=grant-m1] [data-testid=grant-remove]');
	expect(vaultApi.revokeGrant).toHaveBeenCalledWith('v2', 'g-m1');
});

// --- teams and rotation ----------------------------------------------------

const teamOf = (id: string, over: object = {}) => ({
	id,
	name: `Team ${id}`,
	kind: 'custom',
	isMember: true,
	key: { keyId: 1, publicKey: 'AAAA', stale: false, grant: null },
	orgId: 'o1',
	status: 'ready',
	...over,
});
const teamGrant = (id: string, role: string) => ({
	id: `g-${id}`,
	granteeType: 'team',
	teamId: id,
	teamName: `Team ${id}`,
	role,
	keyVersion: 1,
});

test('the share dialog offers teams with a key as recipients and lists team grants', async () => {
	vaultApi.listGrants.mockResolvedValue([
		grantOf('m1', 'write'),
		teamGrant('t1', 'read'),
	]);
	orgApi.listMembers.mockResolvedValue([member('m1', true)]);
	useTeamsStore().teams = vi.fn(() => [
		teamOf('t1'),
		teamOf('t2'),
		teamOf('t3', { key: null, status: 'waiting-team-key' }),
	]) as never;
	await mountShare();
	expect(q('[data-testid=grant-team-t1]')!.textContent).toContain('Team t1');
	// A team that has access already or has no key is not offered.
	expect(q('[data-testid=team-candidate-t1]')).toBeNull();
	expect(q('[data-testid=team-candidate-t3]')).toBeNull();
	expect(q('[data-testid=team-candidate-t2]')!.textContent).toContain(
		'Team t2'
	);
});

test('sharing with a team wraps through the store with the chosen role and reloads', async () => {
	vaultApi.listGrants.mockResolvedValue([]);
	orgApi.listMembers.mockResolvedValue([]);
	useTeamsStore().teams = vi.fn(() => [teamOf('t2')]) as never;
	const grant = vi
		.spyOn(useItemsStore(), 'grantTeam')
		.mockResolvedValue({} as never);
	await mountShare();
	await choose('[data-testid=share-role]', 'manage');
	await click('[data-testid=team-candidate-t2] button');
	expect(grant).toHaveBeenCalledWith('v2', 't2', 'manage');
	expect(vaultApi.listGrants).toHaveBeenCalledTimes(2);
});

test('team grants change their role and are removed like member grants; T-NK is shown', async () => {
	vaultApi.listGrants.mockResolvedValue([teamGrant('t1', 'read')]);
	orgApi.listMembers.mockResolvedValue([]);
	vaultApi.updateGrant.mockResolvedValue(undefined);
	vaultApi.revokeGrant.mockResolvedValue(undefined);
	await mountShare();
	await choose(
		'[data-testid=grant-team-t1] [data-testid=grant-role]',
		'write'
	);
	expect(vaultApi.updateGrant).toHaveBeenCalledWith('v2', 'g-t1', 'write');
	await click('[data-testid=grant-team-t1] [data-testid=grant-remove]');
	expect(vaultApi.revokeGrant).toHaveBeenCalledWith('v2', 'g-t1');
	mounted!.unmount();
	document.body.innerHTML = '';
	useTeamsStore().teams = vi.fn(() => [teamOf('t2')]) as never;
	vi.spyOn(useItemsStore(), 'grantTeam').mockRejectedValue(apiError('T-NK'));
	await mountShare();
	await click('[data-testid=team-candidate-t2] button');
	expect(q('[data-testid=share-error]')!.textContent).toContain(
		en.errors['T-NK']
	);
});

test('a running rotation replaces "rotation recommended" in the sidebar', async () => {
	useItemsStore().vaults = [
		vaultInfo({ id: 'v1', name: 'A', keyStale: true }),
		vaultInfo({ id: 'v2', name: 'B', keyStale: true }),
	];
	useRotationStore().progress = {
		kind: 'vault',
		id: 'v1',
		done: 2,
		total: 5,
	};
	await mountVault();
	expect(q('[data-testid=vault-v1]')!.textContent).not.toContain(
		en.vault.rotationRecommended
	);
	// On its own line, not in the truncated name, where it was cut off.
	const status = q('[data-testid=rotation-status]')!;
	expect(status.textContent).toContain('2/5');
	expect(status.closest('.truncate')).toBeNull();
	expect(q('[data-testid=vault-v2]')!.textContent).toContain(
		en.vault.rotationRecommended
	);
});
