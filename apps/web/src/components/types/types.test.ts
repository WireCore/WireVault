import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import type { TemplateDefJs } from '@wirevault/core-wasm';
import { de, en } from '../../locales';

const crypto = vi.hoisted(() => ({
	dataRecordToJson: vi.fn(),
	newItem: vi.fn(),
}));
const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
// The data vaults as the items store holds them after a load.
const items = vi.hoisted(() => ({
	vaults: [] as object[],
	dataVaults: [] as object[],
	records: new Map<string, object>(),
	locked: [] as object[],
	load: vi.fn(),
	unlockCheck: () => () => true,
	createDataVault: vi.fn(),
	putRecord: vi.fn(),
	purgeRecord: vi.fn(),
	grantTeam: vi.fn(),
}));
const orgs = vi.hoisted(() => ({ orgs: [] as object[] }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => items,
}));
vi.mock('@wirevault/client/stores/orgs', () => ({ useOrgsStore: () => orgs }));
vi.mock('@wirevault/client/stores/teams', () => ({
	useTeamsStore: () => ({ teams: () => [] }),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({}),
}));

import TemplateEditor from './TemplateEditor.vue';
import TemplateList from './TemplateList.vue';
import type { DataScope } from '@wirevault/client/stores/data';

const template = (over: Partial<TemplateDefJs> = {}): TemplateDefJs => ({
	kind: 'template',
	name: 'Router',
	icon: 'server',
	version: 2,
	sections: [
		{
			id: 'main',
			label: null,
			fields: [
				{
					id: 'f1',
					type: 'text',
					label: 'Host',
					role: null,
					required: true,
					default: null,
					options: null,
				},
			],
		},
	],
	...over,
});
const vault = (id: string, orgId: string | null) => ({
	id,
	name: 'data',
	role: 'manage',
	revision: 1,
	keyVersion: 1,
	orgId,
	keyStale: false,
	exposedAt: null,
	rotating: null,
});
const org: DataScope = { kind: 'org', orgId: 'o1' };

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	items.dataVaults = [vault('d1', null), vault('d2', 'o1')];
	items.records = new Map([
		[
			't1',
			{
				id: 't1',
				vaultId: 'd2',
				revision: 3,
				deletedAt: null,
				record: template(),
			},
		],
	]);
	orgs.orgs = [{ id: 'o1', role: 'member' }];
	crypto.dataRecordToJson.mockResolvedValue('{}');
});

type Mounted = VueWrapper;
const plugins = () => [
	createI18n({ legacy: false, locale: 'en', messages: { en, de } }),
];
const has = (w: Mounted, testid: string) =>
	w.find(`[data-testid="${testid}"]`).exists();

test('members see org templates read-only', async () => {
	const w = mount(TemplateList, {
		props: { scope: org },
		global: { plugins: plugins() },
	});
	await flushPromises();
	expect(w.get('[data-testid="template-t1"]').text()).toContain('Router');
	expect(has(w, 'templates-readonly')).toBe(true);
	for (const testid of [
		'template-new',
		'template-edit-t1',
		'template-delete-t1',
	])
		expect(has(w, testid)).toBe(false);

	// An admin of the same org edits them.
	orgs.orgs = [{ id: 'o1', role: 'admin' }];
	const admin = mount(TemplateList, {
		props: { scope: org },
		global: { plugins: plugins() },
	});
	await flushPromises();
	expect(has(admin, 'templates-readonly')).toBe(false);
	await admin.get('[data-testid="template-edit-t1"]').trigger('click');
	expect(has(admin, 'template-editor')).toBe(true);
	expect(
		(admin.get('[data-testid="template-name"]').element as HTMLInputElement)
			.value
	).toBe('Router');
});

test('`edit` opens the editor of that template, only for those who may change it', async () => {
	const open = async () => {
		const w = mount(TemplateList, {
			props: { scope: org, edit: 't1' },
			global: { plugins: plugins() },
		});
		await flushPromises();
		return w;
	};
	expect(has(await open(), 'template-editor')).toBe(false);
	orgs.orgs = [{ id: 'o1', role: 'admin' }];
	const w = await open();
	expect(
		(w.get('[data-testid="template-name"]').element as HTMLInputElement)
			.value
	).toBe('Router');
});

test('`from` opens a new template with the fields of a built-in type', async () => {
	orgs.orgs = [{ id: 'o1', role: 'admin' }];
	crypto.newItem.mockResolvedValue({
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					{ id: 'host', type: 'text', role: null, value: null },
					{
						id: 'password',
						type: 'concealed',
						role: 'password',
						value: null,
					},
				],
			},
		],
	});
	items.putRecord.mockResolvedValue({ id: 'new' });
	const w = mount(TemplateList, {
		props: { scope: org, from: 'server' },
		global: { plugins: plugins() },
	});
	await flushPromises();
	expect(crypto.newItem).toHaveBeenCalledWith('server');
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(crypto.dataRecordToJson).toHaveBeenLastCalledWith(
		expect.objectContaining({
			name: 'Server (custom)',
			icon: 'server',
			sections: [
				expect.objectContaining({
					id: 'main',
					fields: [
						expect.objectContaining({
							id: 'host',
							label: en.templates.server.fields.host,
						}),
						expect.objectContaining({
							id: 'password',
							role: 'password',
						}),
					],
				}),
			],
		})
	);
	// Saved as a new one, and the page forgets the question.
	expect(items.putRecord).toHaveBeenCalledOnce();
	expect(w.emitted('closed')).toHaveLength(1);
});

test('editor rejects an invalid template with the field error', async () => {
	orgs.orgs = [{ id: 'o1', role: 'owner' }];
	// The core refuses a field without a label, wherever it sits.
	crypto.dataRecordToJson.mockImplementation(
		async (record: TemplateDefJs) => {
			if (record.sections.some((s) => s.fields.some((f) => !f.label)))
				throw new Error('ITEM_INVALID');
			return '{}';
		}
	);
	const w = mount(TemplateEditor, {
		props: { scope: org, template: { id: 't1', def: template() } },
		global: { plugins: plugins() },
	});
	await w.get('[data-testid="field-label-f1"]').setValue('');
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(w.get('[data-testid="field-error-f1"]').text()).toBe(
		en.types.fieldInvalid
	);
	expect(has(w, 'name-error')).toBe(false);
	expect(items.putRecord).not.toHaveBeenCalled();
	expect(items.createDataVault).not.toHaveBeenCalled();
	expect(w.emitted('saved')).toBeUndefined();

	// Fixed: the error goes and the template is saved with the next version.
	items.putRecord.mockResolvedValue({});
	await w.get('[data-testid="field-label-f1"]').setValue('Address');
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(has(w, 'field-error-f1')).toBe(false);
	expect(items.putRecord).toHaveBeenCalledWith(
		'd2',
		't1',
		3,
		expect.objectContaining({ version: 3 })
	);
	expect(w.emitted('saved')).toHaveLength(1);
});

const mountEditor = (def: TemplateDefJs | null = template()) =>
	mount(TemplateEditor, {
		props: { scope: org, template: def && { id: 't1', def } },
		global: { plugins: plugins() },
		attachTo: document.body,
	});
const select = (over: object = {}) => ({
	id: 'f2',
	type: 'select',
	label: 'Model',
	role: null,
	required: false,
	default: null,
	options: ['A'],
	...over,
});
const withFields = (...fields: object[]) =>
	template({
		sections: [{ id: 'main', label: null, fields }],
	} as Partial<TemplateDefJs>);

test('options are taken as typed and tidied when the field is left', async () => {
	orgs.orgs = [{ id: 'o1', role: 'owner' }];
	items.putRecord.mockResolvedValue({});
	const w = mountEditor(withFields(select()));
	const box = w.get('[data-testid="field-options-f2"]');
	// A new line stays while typing; nothing is tidied on each key.
	await box.setValue('A\n');
	expect((box.element as HTMLTextAreaElement).value).toBe('A\n');
	await box.setValue('A\n  B \n\n');
	expect((box.element as HTMLTextAreaElement).value).toBe('A\n  B \n\n');
	await box.trigger('blur');
	expect((box.element as HTMLTextAreaElement).value).toBe('A\nB');

	// Saved without leaving the field: tidied too.
	await box.setValue('A\nC\n');
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	const saved = items.putRecord.mock.calls[0][3] as TemplateDefJs;
	expect(saved.sections[0].fields[0].options).toEqual(['A', 'C']);
	w.unmount();
});

test('"too large" only for the size code; the first wrong field gets the focus', async () => {
	orgs.orgs = [{ id: 'o1', role: 'owner' }];
	// Too many parts: the core says ITEM_INVALID, no part is wrong alone.
	crypto.dataRecordToJson.mockImplementation(
		async (record: TemplateDefJs) => {
			if (record.sections.length > 1) throw new Error('ITEM_INVALID');
			return '{}';
		}
	);
	const w = mountEditor();
	await w.get('[data-testid="add-section"]').trigger('click');
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(w.get('[data-testid="form-error"]').text()).toBe(en.types.invalid);
	expect(w.get('[data-testid="form-error"]').text()).not.toContain('large');

	// A default over the limit: ITEM_TOO_LARGE, and the field is marked.
	crypto.dataRecordToJson.mockImplementation(
		async (record: TemplateDefJs) => {
			const long = record.sections.some((s) =>
				s.fields.some(
					(f) => typeof f.default === 'string' && f.default.length > 5
				)
			);
			if (long) throw new Error('ITEM_TOO_LARGE');
			return '{}';
		}
	);
	const big = mountEditor(
		withFields(
			{ ...select(), id: 'f0', label: 'Fine' },
			{
				id: 'f1',
				type: 'text',
				label: 'Host',
				role: null,
				required: false,
				default: 'far too long',
				options: null,
			}
		)
	);
	await big.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(big.get('[data-testid="form-error"]').text()).toBe(
		en.types.tooLarge
	);
	expect(has(big, 'field-error-f1')).toBe(true);
	expect(has(big, 'field-error-f0')).toBe(false);
	expect(document.activeElement).toBe(
		big.get('[data-testid="field-label-f1"]').element
	);
	w.unmount();
	big.unmount();
});

test('a field name used twice gets a hint, but saving is allowed', async () => {
	orgs.orgs = [{ id: 'o1', role: 'owner' }];
	items.putRecord.mockResolvedValue({});
	const w = mountEditor();
	await w.get('[data-testid="add-field-main"]').trigger('click');
	const ids = w
		.findAll('[data-testid^="template-field-"]')
		.map((f) =>
			f.attributes('data-testid')!.slice('template-field-'.length)
		);
	const second = ids.find((id) => id !== 'f1')!;
	expect(w.text()).not.toContain(en.types.duplicateLabel);
	await w.get(`[data-testid="field-label-${second}"]`).setValue(' host ');
	expect(w.get('[data-testid="template-field-f1"]').text()).toContain(
		en.types.duplicateLabel
	);
	expect(w.get(`[data-testid="template-field-${second}"]`).text()).toContain(
		en.types.duplicateLabel
	);
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(items.putRecord).toHaveBeenCalledOnce();
	w.unmount();
});

test('an admin creates an org template: version 1 in the org data vault', async () => {
	orgs.orgs = [{ id: 'o1', role: 'admin' }];
	items.putRecord.mockResolvedValue({ id: 'new' });
	const w = mount(TemplateList, {
		props: { scope: org },
		global: { plugins: plugins() },
	});
	await w.get('[data-testid="template-new"]').trigger('click');
	await w.get('[data-testid="template-name"]').setValue('Switch');
	await w.get('[data-testid="add-field-main"]').trigger('click');
	await w.get('[data-testid="template-save"]').trigger('click');
	await flushPromises();
	expect(items.createDataVault).not.toHaveBeenCalled();
	const [vaultId, id, revision, record] = items.putRecord.mock.calls[0] as [
		string,
		string,
		number,
		TemplateDefJs,
	];
	expect([vaultId, revision]).toEqual(['d2', 0]);
	expect(id).not.toBe('t1');
	expect(record).toMatchObject({
		kind: 'template',
		name: 'Switch',
		version: 1,
	});
	expect(record.sections[0].fields).toHaveLength(1);
	// Back to the list.
	expect(has(w, 'template-editor')).toBe(false);
});

test('deleting a template asks, says it is final and purges it', async () => {
	orgs.orgs = [{ id: 'o1', role: 'owner' }];
	ui.confirm.mockResolvedValue(true);
	items.purgeRecord.mockResolvedValue(undefined);
	const w = mount(TemplateList, {
		props: { scope: org },
		global: { plugins: plugins() },
	});
	await w.get('[data-testid="template-delete-t1"]').trigger('click');
	await flushPromises();
	expect(ui.confirm.mock.calls[0][0]).toMatchObject({
		description: en.types.deleteBody.replace('{name}', 'Router'),
	});
	expect(en.types.deleteBody).not.toContain('trash');
	expect(items.purgeRecord).toHaveBeenCalledExactlyOnceWith('t1');
});
