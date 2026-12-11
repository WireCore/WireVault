import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import type { TemplateDefJs } from '@wirevault/core-wasm';
import en from '../../locales/en.json';
import de from '../../locales/de.json';

const crypto = vi.hoisted(() => ({ dataRecordToJson: vi.fn() }));
// The data vaults as the items store holds them after a load.
const items = vi.hoisted(() => ({
	vaults: [] as object[],
	dataVaults: [] as object[],
	records: new Map<string, object>(),
	load: vi.fn(),
	createDataVault: vi.fn(),
	putRecord: vi.fn(),
	trashRecord: vi.fn(),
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
