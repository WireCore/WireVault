import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { h } from 'vue';
import {
	createMemoryHistory,
	createRouter,
	RouterView,
	type Router,
} from 'vue-router';
import type {
	FieldJs,
	ItemJs,
	TemplateDefFieldJs,
	TemplateDefJs,
} from '@wirevault/core-wasm';
import { de, en } from '../../locales';
import { appHostKey, type AppHost } from '../../host';

const crypto = vi.hoisted(() => ({
	lockAll: vi.fn().mockResolvedValue(undefined),
	totpCode: vi.fn(),
	newItem: vi.fn(),
	newItemFromTemplate: vi.fn(),
	reconcileItem: vi.fn(),
	changeItemType: vi.fn(),
	missingRequired: vi.fn(),
	validateItem: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import VaultView from '../../views/VaultView.vue';
import {
	useItemsStore,
	type DecryptedItem,
	type VaultInfo,
} from '@wirevault/client/stores/items';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';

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
const orgInfo = (id: string) => ({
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
});
const tfield = (
	id: string,
	label: string,
	over: Partial<TemplateDefFieldJs> = {}
): TemplateDefFieldJs => ({
	id,
	type: 'text',
	label,
	role: null,
	required: false,
	default: null,
	options: null,
	...over,
});
const template = (
	name: string,
	fields: TemplateDefFieldJs[]
): TemplateDefJs => ({
	kind: 'template',
	name,
	icon: 'server',
	version: 2,
	sections: [{ id: 'main', label: null, fields }],
});
// The own template "Router" (v2): a required host and a port with a default.
const ROUTER = template('Router', [
	tfield('host', 'Host', { required: true }),
	tfield('port', 'Port', { default: '22' }),
]);
const field = (id: string, label: string | null, value = ''): FieldJs => ({
	id,
	type: 'text',
	role: null,
	label,
	value,
});
const custom = (
	type: string,
	fields: FieldJs[],
	more: ItemJs['sections'] = []
): ItemJs => ({
	type,
	templateVersion: 1,
	title: 'Edge',
	sections: [{ id: 'main', label: null, fields }, ...more],
});
let n = 0;
function put(item: ItemJs, vaultId = 'v1') {
	const id = `00000000-0000-7000-8000-00000000${String(n++).padStart(4, '0')}`;
	const entry: DecryptedItem = {
		id,
		vaultId,
		revision: 2,
		item,
		deletedAt: null,
		updatedAt: '2026-01-01T00:00:00Z',
	};
	useItemsStore().items.set(id, entry);
	return id;
}

let mounted: ReturnType<typeof mount> | undefined;
let testRouter: Router;
async function mountVault(url = '/', host?: AppHost) {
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
			{ path: '/orgs/:orgId', name: 'org', component: stub },
		],
	});
	testRouter = router;
	await router.push(url);
	mounted = mount(() => h(RouterView), {
		attachTo: document.body,
		global: {
			provide: host ? { [appHostKey as symbol]: host } : {},
			plugins: [
				router,
				createI18n({
					legacy: false,
					locale: 'en',
					messages: { en, de },
				}),
			],
		},
	});
	await flushPromises();
	return mounted;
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
const choose = async (sel: string, value: string) => {
	const select = q<HTMLSelectElement>(sel)!;
	select.value = value;
	select.dispatchEvent(new Event('change', { bubbles: true }));
	await flushPromises();
};
const options = (sel: string) =>
	[...q<HTMLSelectElement>(sel)!.options]
		.filter((o) => o.value)
		.map((o) => o.text);
// The type chooser behind "New item".
const newItem = async (type: string) => {
	await click('[data-testid=new-item]');
	await click(`[data-testid="type-${type}"]`);
};
let headings: string[] = [];
const offered = async () => {
	await click('[data-testid=new-item]');
	headings = qa('[data-testid=type-chooser] h3').map((h) => h.textContent);
	const names = qa('button[data-testid^="type-"]').map((e) =>
		e.querySelector('[title]')!.getAttribute('title')
	);
	await click('[data-testid=chooser-cancel]');
	return names;
};
const text = () => body().textContent ?? '';
// The types the filter of the list offers.
const typeChoices = async () => {
	await click('[data-testid=filter-type]');
	const names = qa('[data-testid=filter-type-option]').map((e) =>
		e.textContent.trim()
	);
	await click('[data-testid=filter-type]');
	return names;
};

beforeEach(() => {
	n = 0;
	setActivePinia(createPinia());
	useSessionStore().user = { id: 'u1', email: 'a@b.c' };
	const items = useItemsStore();
	items.vaults = [
		vaultInfo({}),
		vaultInfo({ id: 'v2', name: 'Shared', orgId: 'o1' }),
		vaultInfo({ id: 'v3', name: 'Other', orgId: 'o2' }),
	];
	// One data vault per scope; each holds one template.
	items.dataVaults = [
		vaultInfo({ id: 'd1' }),
		vaultInfo({ id: 'd2', orgId: 'o1' }),
		vaultInfo({ id: 'd3', orgId: 'o2' }),
	];
	const record = (id: string, vaultId: string, def: TemplateDefJs) =>
		items.records.set(id, {
			id,
			vaultId,
			revision: 1,
			deletedAt: null,
			record: def,
		});
	record('own', 'd1', ROUTER);
	record('org1', 'd2', template('Switch', [tfield('ports', 'Ports')]));
	record('org2', 'd3', template('Printer', [tfield('ip', 'IP')]));
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [orgInfo('o1'), orgInfo('o2')],
	});
	useVaultStore().status = 'unlocked';
	vi.resetAllMocks();
	crypto.lockAll.mockResolvedValue(undefined);
	crypto.validateItem.mockResolvedValue(undefined);
	crypto.newItem.mockImplementation(async (type: string) => custom(type, []));
	// What the core does, for the template ROUTER only: the port comes in
	// with its default, nothing is removed.
	crypto.reconcileItem.mockImplementation(async (item: ItemJs) => ({
		...item,
		templateVersion: 2,
		sections: item.sections.map((s) =>
			s.id === 'main' && !s.fields.some((f) => f.id === 'port')
				? {
						...s,
						fields: [
							...s.fields.slice(0, 1),
							field('port', 'Port', '22'),
							...s.fields.slice(1),
						],
					}
				: s
		),
	}));
	crypto.missingRequired.mockResolvedValue([]);
	vi.spyOn(useHealthStore(), 'checkSaved').mockResolvedValue(undefined);
	ui.confirm.mockReset();
});
afterEach(() => {
	mounted?.unmount();
	document.body.innerHTML = '';
});

test('new item from a personal template', async () => {
	crypto.newItemFromTemplate.mockResolvedValue({
		...custom('t:own', [
			field('host', 'Host'),
			field('port', 'Port', '22'),
		]),
		title: '',
		templateVersion: 2,
	});
	await mountVault();
	// Built-in types first, then the own templates; the private vault gets
	// no org template.
	expect((await offered()).slice(-2)).toEqual(['Kubeconfig', 'Router']);
	await newItem('t:own');
	expect(crypto.newItemFromTemplate).toHaveBeenCalledExactlyOnceWith(
		'own',
		ROUTER
	);
	expect(crypto.newItem).not.toHaveBeenCalled();
	expect(q('[data-testid=item-editor]')!.textContent).toContain('Router');
	expect(q('[data-testid=field-host]')!.textContent).toContain('Host');
	// Template fields keep the template's label: no rename, no remove.
	expect(q('[data-testid=label-host]')).toBeNull();
	expect(q('[data-testid=remove-host]')).toBeNull();
});

test("org templates are offered only for that org's vaults, named with the org", async () => {
	await mountVault();
	await click('[data-testid=vault-v2]');
	expect((await offered()).slice(-3)).toEqual([
		'Kubeconfig',
		'Router',
		'Switch',
	]);
	expect(headings).toEqual(['Your templates', 'Templates of Org o1']);
	await click('[data-testid=vault-v3]');
	expect((await offered()).slice(-3)).toEqual([
		'Kubeconfig',
		'Router',
		'Printer',
	]);
	// An org template of the same name as an own one is told apart.
	useItemsStore().records.set('org1', {
		id: 'org1',
		vaultId: 'd2',
		revision: 1,
		deletedAt: null,
		record: template('Router', [tfield('ports', 'Ports')]),
	});
	await click('[data-testid=vault-v2]');
	expect((await offered()).slice(-2)).toEqual(['Router', 'Router']);
	await click('[data-testid=vault-v1]');
	const last = await offered();
	expect(last).not.toContain('Switch');
	expect(last).not.toContain('Printer');
});

test('the type chooser filters by name and links to the own types', async () => {
	await mountVault();
	await click('[data-testid=new-item]');
	const names = () =>
		qa('button[data-testid^="type-"]').map((e) =>
			e.querySelector('[title]')!.getAttribute('title')
		);
	expect(names()).toContain('Login');
	const search = q<HTMLInputElement>('[data-testid=chooser-search]')!;
	search.value = 'rout';
	search.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
	expect(names()).toEqual(['Router']);
	search.value = 'zzz';
	search.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
	expect(names()).toEqual([]);
	expect(q('[data-testid=type-chooser]')!.textContent).toContain(
		en.typeChooser.none
	);
	// Settings hold the editor for own types.
	await click('[data-testid=chooser-create]');
	expect(q('[data-testid=type-chooser]')).toBeNull();
	await vi.waitFor(() =>
		expect(testRouter.currentRoute.value.name).toBe('settings')
	);
	expect(testRouter.currentRoute.value.query).toEqual({
		tab: 'types',
		new: '1',
	});
});

test('in an org vault the type chooser leads to the templates of that org', async () => {
	await mountVault();
	const orgs = useOrgsStore();
	const org = orgs.orgs.find((o) => o.id === 'o1')!;
	org.role = 'member';
	await click('[data-testid=vault-v2]');
	await click('[data-testid=new-item]');
	expect(q('[data-testid=chooser-create]')).toBeNull();
	org.role = 'admin';
	await flushPromises();
	expect(q('[data-testid=chooser-create]')!.textContent).toContain(org.name);
	await click('[data-testid=chooser-create]');
	await vi.waitFor(() =>
		expect(testRouter.currentRoute.value.name).toBe('org')
	);
	expect(testRouter.currentRoute.value.params.orgId).toBe(org.id);
	expect(testRouter.currentRoute.value.query.tab).toBe('types');
});

test('the type chooser offers no own-type editor on the desktop', async () => {
	await mountVault('/', {
		kind: 'desktop',
		signOut: async () => {},
		openWebApp: () => {},
	});
	await click('[data-testid=new-item]');
	expect(q('[data-testid=type-chooser]')).not.toBeNull();
	expect(q('[data-testid=chooser-create]')).toBeNull();
});

test('the menu of an item leads to its type, for those who may change it', async () => {
	const own = put(custom('t:own', []));
	const shared = put(custom('t:org1', []), 'v2');
	const builtin = put(custom('login', []));
	const builtinShared = put(custom('login', []), 'v2');
	await mountVault();
	const org = useOrgsStore().orgs.find((o) => o.id === 'o1')!;
	const entry = async (id: string) => {
		await testRouter.push(`/items/${id}`);
		await flushPromises();
		await click('[data-testid=item-more]');
		const found = qa('[role=menuitem]').find((e) =>
			[en.types.editType, en.types.copyType].includes(
				e.textContent.trim()
			)
		);
		if (!found) await click('[data-testid=item-more]');
		return found;
	};
	org.role = 'member';
	expect(await entry(shared)).toBeUndefined();
	expect(await entry(builtinShared)).toBeUndefined();
	org.role = 'admin';
	// A built-in type is copied to where the vault belongs.
	for (const [id, name] of [
		[builtin, 'settings'],
		[builtinShared, 'org'],
	]) {
		const copy = (await entry(id))!;
		expect(copy.textContent.trim()).toBe(en.types.copyType);
		copy.click();
		await vi.waitFor(() =>
			expect(testRouter.currentRoute.value).toMatchObject({
				name,
				query: { tab: 'types', from: 'login' },
			})
		);
	}
	(await entry(shared))!.click();
	await vi.waitFor(() =>
		expect(testRouter.currentRoute.value).toMatchObject({
			name: 'org',
			params: { orgId: 'o1' },
			query: { tab: 'types', edit: 'org1' },
		})
	);
	(await entry(own))!.click();
	await vi.waitFor(() =>
		expect(testRouter.currentRoute.value).toMatchObject({
			name: 'settings',
			query: { tab: 'types', edit: 'own' },
		})
	);
});

test('item of an unreadable template shows its own labels', async () => {
	// Deleted template, and a template of another org than the vault's.
	const gone = put(custom('t:gone', [field('serial', 'Serial', 'X1')]));
	const foreign = put(
		custom('t:org2', [field('ip', 'Address', '10.0.0.1')]),
		'v2'
	);
	await mountVault(`/items/${gone}`);
	expect(q('[data-testid=item-detail]')!.textContent).toContain(
		'Unknown type'
	);
	// The type filter names it too.
	expect(await typeChoices()).toContain('Unknown type');
	expect(text()).toContain('Serial');
	expect(text()).toContain('X1');
	expect(crypto.reconcileItem).not.toHaveBeenCalled();

	// Still editable as plain fields; no required check without a template.
	const save = vi
		.spyOn(useItemsStore(), 'save')
		.mockImplementation(async (entry) => ({ ...entry, revision: 3 }));
	await click('[data-testid=edit]');
	expect(q<HTMLInputElement>('input[data-testid=label-serial]')!.value).toBe(
		'Serial'
	);
	await click('[data-testid=save]');
	expect(save).toHaveBeenCalledOnce();
	expect(crypto.missingRequired).not.toHaveBeenCalled();

	mounted?.unmount();
	await mountVault(`/items/${foreign}`);
	expect(text()).toContain('Unknown type');
	expect(text()).toContain('Address');
	expect(text()).not.toContain('Printer');
	expect(crypto.reconcileItem).not.toHaveBeenCalled();
});

test('reconciled item shows a new template field and keeps a removed one', async () => {
	// Written under version 1: `note` is gone from the template since, `port`
	// is new. The stored label of `host` is old, the template's wins.
	const stored = custom('t:own', [
		field('host', 'Hostname', 'gw.local'),
		field('note', 'Note', 'keep me'),
	]);
	const id = put(stored);
	const save = vi.spyOn(useItemsStore(), 'save');
	await mountVault(`/items/${id}`);
	expect(crypto.reconcileItem).toHaveBeenCalledWith(stored, ROUTER);
	const detail = q('[data-testid=item-detail]')!.textContent;
	expect(detail).toContain('Router');
	expect(detail).toContain('Host');
	expect(detail).not.toContain('Hostname');
	expect(detail).toContain('Port');
	expect(detail).toContain('22');
	expect(detail).toContain('Note');
	expect(detail).toContain('keep me');
	expect(await typeChoices()).toContain('Router');

	await click('[data-testid=edit]');
	expect(
		qa('[data-testid=item-editor] [data-testid^=field-]').map(
			(e) => e.dataset.testid
		)
	).toEqual(['field-host', 'field-port', 'field-note']);
	// Display only: nothing was written, the store keeps the stored item.
	expect(save).not.toHaveBeenCalled();
	expect(useItemsStore().items.get(id)!.item).toEqual(stored);
	// Opening the editor is no change: cancel asks nothing.
	await click('[data-testid=cancel]');
	expect(ui.confirm).not.toHaveBeenCalled();
});

test('save is refused while a required field is empty', async () => {
	const id = put(custom('t:own', [field('host', 'Host')]));
	const save = vi
		.spyOn(useItemsStore(), 'save')
		.mockImplementation(async (entry) => ({ ...entry, revision: 3 }));
	crypto.missingRequired.mockResolvedValueOnce(['host']);
	await mountVault(`/items/${id}`);
	await click('[data-testid=edit]');
	await click('[data-testid=save]');
	expect(crypto.missingRequired).toHaveBeenCalledWith(
		expect.objectContaining({ type: 't:own' }),
		ROUTER
	);
	expect(save).not.toHaveBeenCalled();
	expect(q('[data-testid=missing-host]')).not.toBeNull();
	expect(q('[data-testid=form-error]')!.textContent).toContain('Host');
	// The note belongs to the input: marked and described by it.
	const input = q<HTMLInputElement>('input[data-testid=value-host]')!;
	expect(input.getAttribute('aria-invalid')).toBe('true');
	expect(input.getAttribute('aria-describedby')).toBe('missing-host');
	expect(q('#missing-host')!.textContent).toContain('Required');
	// Not on the fields that are fine.
	expect(
		q('input[data-testid=value-port]')!.getAttribute('aria-invalid')
	).toBeNull();

	// Filled in: the core finds nothing missing and the item with the value
	// is saved.
	input.value = 'gw.local';
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await flushPromises();
	await click('[data-testid=save]');
	const [checked] = crypto.missingRequired.mock.lastCall as [ItemJs];
	expect(checked.sections[0].fields.find((f) => f.id === 'host')?.value).toBe(
		'gw.local'
	);
	expect(save).toHaveBeenCalledOnce();
	expect(save.mock.calls[0][0].item).toMatchObject({
		type: 't:own',
		templateVersion: 2,
	});
	expect(q('[data-testid=missing-host]')).toBeNull();
	expect(input.getAttribute('aria-invalid')).toBeNull();
});

test('without a reconcile the editor shows the stored item and names missing fields by their label', async () => {
	// Stored without the template's fields; bringing it up to the template
	// fails.
	const stored = custom('t:own', [field('serial', 'Serial', 'X1')]);
	const id = put(stored);
	crypto.reconcileItem.mockRejectedValue(new Error('ITEM_INVALID'));
	crypto.missingRequired.mockResolvedValueOnce(['host']);
	const save = vi.spyOn(useItemsStore(), 'save');
	await mountVault(`/items/${id}`);
	await click('[data-testid=edit]');
	// The stored item as it is: editable, nothing lost.
	expect(
		qa('[data-testid=item-editor] [data-testid^=field-]').map(
			(e) => e.dataset.testid
		)
	).toEqual(['field-serial']);
	await click('[data-testid=save]');
	expect(save).not.toHaveBeenCalled();
	const error = q('[data-testid=form-error]')!.textContent;
	expect(error).toContain('Host');
	expect(error).not.toContain('host');
});

test('after a type change the required check follows the new type', async () => {
	const id = put({
		type: 'note',
		templateVersion: 1,
		title: 'Edge',
		sections: [{ id: 'main', label: null, fields: [] }],
	});
	crypto.changeItemType.mockResolvedValue(
		custom('t:own', [field('host', 'Host'), field('port', 'Port', '22')])
	);
	crypto.missingRequired.mockResolvedValueOnce(['host']);
	const save = vi.spyOn(useItemsStore(), 'save');
	await mountVault(`/items/${id}`);
	await click('[data-testid=edit]');
	await choose('[data-testid=change-type]', 't:own');
	await click('[data-testid=save]');
	expect(crypto.missingRequired).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ type: 't:own' }),
		ROUTER
	);
	expect(save).not.toHaveBeenCalled();
	expect(q('[data-testid=missing-host]')).not.toBeNull();
});

test('the search never finds templates or collections', async () => {
	put(custom('t:own', [field('host', 'Host', 'gw.local')]));
	useItemsStore().records.set('c1', {
		id: 'c1',
		vaultId: 'd1',
		revision: 1,
		deletedAt: null,
		record: { kind: 'collection', name: 'Switchboard' },
	});
	await mountVault();
	await click('[data-testid=search-toggle]');
	const search = async (value: string) => {
		const input = q<HTMLInputElement>('input[type=search]')!;
		input.value = value;
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await flushPromises();
		return qa('[data-testid=item-title]').map((e) => e.textContent.trim());
	};
	expect(await search('gw.local')).toEqual(['Edge']);
	// Template names (Router, Switch, Printer) and a collection name.
	for (const name of ['Router', 'Switch', 'Printer', 'Switchboard'])
		expect(await search(name)).toEqual([]);
});

test('a type change asks before it drops filled fields', async () => {
	const login: ItemJs = {
		type: 'login',
		templateVersion: 1,
		title: 'Edge',
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					{ ...field('username', null, 'admin'), role: 'username' },
					field('pin', 'PIN', '1234'),
				],
			},
		],
	};
	const id = put(login);
	const changed = custom(
		't:own',
		[field('host', 'Host', ''), field('port', 'Port', '22')],
		[
			{
				id: 'other',
				label: 'Other',
				fields: [
					field('username', 'username', 'admin'),
					field('pin', 'PIN', '1234'),
				],
			},
		]
	);
	crypto.changeItemType.mockResolvedValue(changed);
	const save = vi
		.spyOn(useItemsStore(), 'save')
		.mockImplementation(async (entry) => ({ ...entry, revision: 3 }));
	await mountVault(`/items/${id}`);
	await click('[data-testid=edit]');
	expect(options('[data-testid=change-type]')).toContain('Router');
	expect(options('[data-testid=change-type]')).toContain('Login');
	await choose('[data-testid=change-type]', 't:own');
	// The fields named as the editor shows them; no keeps type and values.
	expect(ui.confirm).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({
			description: en.editor.typeLossBody
				.replace('{type}', 'Router')
				.replace('{fields}', 'Username, PIN'),
		})
	);
	expect(q<HTMLSelectElement>('[data-testid=change-type]')!.value).toBe(
		'login'
	);
	expect(q('[data-testid=field-pin]')).not.toBeNull();
	ui.confirm.mockResolvedValue(true);
	await choose('[data-testid=change-type]', 't:own');
	expect(crypto.changeItemType).toHaveBeenCalledWith(login, {
		templateId: 'own',
		template: ROUTER,
	});
	// A preview in the editor: nothing is written yet.
	const editor = q('[data-testid=item-editor]')!.textContent;
	expect(editor).toContain('Router');
	expect(q('[data-testid=field-pin]')).toBeNull();
	expect(q('[data-testid=field-username]')).toBeNull();
	expect(save).not.toHaveBeenCalled();
	expect(useItemsStore().items.get(id)!.item.type).toBe('login');

	await click('[data-testid=save]');
	expect(save).toHaveBeenCalledOnce();
	expect(save.mock.calls[0][0].item).toEqual({
		...changed,
		sections: changed.sections.slice(0, 1),
	});
	expect(save.mock.calls[0][1]).toEqual(login);

	// Back to a built-in type.
	crypto.changeItemType.mockClear();
	await click('[data-testid=edit]');
	await choose('[data-testid=change-type]', 'note');
	expect(crypto.changeItemType).toHaveBeenCalledWith(expect.anything(), {
		builtin: 'note',
	});
});

test('history dialog labels custom fields', async () => {
	const current = custom('t:own', [field('host', 'Hostname', 'gw2')]);
	const id = put(current);
	vi.spyOn(useItemsStore(), 'history').mockResolvedValue([
		{
			revision: 1,
			createdAt: '2026-01-01T00:00:00Z',
			item: custom('t:own', [field('host', 'Hostname', 'gw1')]),
		},
	]);
	await mountVault(`/items/${id}`);
	await openHistory();
	await click('[data-testid=history-version]');
	const row = q('[data-testid=diff-host]')!;
	expect(row.dataset.kind).toBe('changed');
	expect(row.textContent).toContain('Host');
	expect(row.textContent).not.toContain('Hostname');
});

test('history labels a version by its own type, not the current one', async () => {
	// Now a note; the versions were a Router and an item of a deleted type.
	const current: ItemJs = {
		type: 'note',
		templateVersion: 1,
		title: 'Edge',
		sections: [{ id: 'main', label: null, fields: [] }],
	};
	const id = put(current);
	vi.spyOn(useItemsStore(), 'history').mockResolvedValue([
		{
			revision: 2,
			createdAt: '2026-01-02T00:00:00Z',
			item: custom('t:own', [field('host', 'Hostname', 'gw1')]),
		},
		{
			revision: 1,
			createdAt: '2026-01-01T00:00:00Z',
			item: custom('t:gone', [field('serial', 'Serial no.', 'X1')]),
		},
	]);
	await mountVault(`/items/${id}`);
	await openHistory();
	await click('[data-testid=history-version][data-revision="2"]');
	// Its template still exists: the template's label.
	expect(q('[data-testid=diff-host]')!.textContent).toContain('Host');
	expect(q('[data-testid=diff-host]')!.textContent).not.toContain('Hostname');
	await click('[data-testid=history-version][data-revision="1"]');
	// Its template is gone: the stored label.
	expect(q('[data-testid=diff-serial]')!.textContent).toContain('Serial no.');
});
