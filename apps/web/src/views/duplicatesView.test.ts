import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { createMemoryHistory, createRouter } from 'vue-router';
import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import { de, en } from '../locales';

/// Finding and merging duplicates (phase 6, task 14).

const crypto = vi.hoisted(() => ({
	totpCode: vi.fn(),
	reconcileItem: vi.fn(),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));
vi.mock('../lib/authClient', () => ({ authClient: {} }));

import DuplicatesView from './DuplicatesView.vue';
import { useItemsStore } from '@wirevault/client/stores/items';

const field = (
	id: string,
	type: string,
	value: string,
	role: string | null = null
): FieldJs => ({ id, type, role, label: null, value });
const login = (title: string, password: string, extra: FieldJs[] = []) =>
	({
		type: 'login',
		templateVersion: 1,
		title,
		sections: [
			{
				id: 'main',
				label: null,
				fields: [
					field('username', 'text', 'alice', 'username'),
					field('password', 'concealed', password, 'password'),
					field('url', 'url', 'https://mail.example.com'),
					...extra,
				],
			},
		],
	}) as ItemJs;
function put(id: string, item: ItemJs, updatedAt: string, vaultId = 'v1') {
	useItemsStore().items.set(id, {
		id,
		vaultId,
		revision: 2,
		item,
		deletedAt: null,
		updatedAt,
	});
}

let mounted: ReturnType<typeof mount> | undefined;
async function mountView() {
	const stub = { template: '<div />' };
	const router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{ path: '/', name: 'home', component: stub },
			{ path: '/items/:id', name: 'item', component: stub },
			{ path: '/duplicates', component: DuplicatesView },
		],
	});
	await router.push('/duplicates');
	mounted = mount(DuplicatesView, {
		attachTo: document.body,
		global: {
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
const q = (sel: string) => document.body.querySelector<HTMLElement>(sel);
const qa = (sel: string) => [
	...document.body.querySelectorAll<HTMLElement>(sel),
];

beforeEach(() => {
	setActivePinia(createPinia());
	crypto.reconcileItem.mockImplementation(async (item: ItemJs) => item);
	const items = useItemsStore();
	items.vaults = [
		{
			id: 'v1',
			name: 'Private',
			role: 'manage',
			orgId: null,
			revision: 1,
			keyVersion: 1,
			keyStale: false,
			exposedAt: null,
			rotating: null,
		},
	];
	put('old', login('Mail', 'one'), '2026-01-01T00:00:00Z');
	put(
		'new',
		login('Mail (2)', 'two', [field('pin', 'concealed', '42')]),
		'2026-02-01T00:00:00Z'
	);
	put('other', login('Other', 'three'), '2026-01-01T00:00:00Z');
	items.attachments.set('old', [
		{
			id: 'at',
			createdAt: '2026-01-01T00:00:00Z',
			name: 'scan.pdf',
			size: 1,
			mime: 'application/pdf',
			sealed: { size: 1, meta: 'm', itemKeyVersion: 1 },
		},
	]);
});
afterEach(() => {
	mounted?.unmount();
	document.body.innerHTML = '';
});

test('a group shows its items, keeps the newest by default and previews what the merge keeps and trashes', async () => {
	await mountView();
	expect(qa('[data-testid=duplicate-group]')).toHaveLength(1);
	expect(
		qa('[data-testid=duplicate-title]').map((e) => e.textContent)
	).toEqual(['Mail', 'Mail (2)', 'Other']);
	const keep = qa('[data-testid=duplicate-keep]') as HTMLInputElement[];
	expect(keep.map((k) => k.checked)).toEqual([false, true, false]);
	// "Other" stays out of the merge.
	const include = qa('[data-testid=duplicate-include]') as HTMLInputElement[];
	include[1].click();
	await flushPromises();
	q('[data-testid=duplicate-preview]')!.click();
	await flushPromises();
	const preview = q('[data-testid=duplicate-merge-preview]')!.textContent;
	expect(preview).toContain('“Mail” then goes to the trash.');
	expect(
		qa('[data-testid=duplicate-change]').map((e) => e.textContent.trim())
	).toEqual([
		'Password from “Mail” has another value and is kept in a section of its own.',
	]);
	expect(q('[data-testid=duplicate-attachments]')!.textContent).toContain(
		'“Mail”'
	);
	expect(preview).toContain('From “Mail”');
});

test('merging saves the keeper with every value and then trashes the others; a failed save trashes nothing', async () => {
	const items = useItemsStore();
	const save = vi
		.spyOn(items, 'save')
		.mockRejectedValueOnce(
			Object.assign(new Error('ITEM_TOO_LARGE'), {
				code: 'ITEM_TOO_LARGE',
			})
		)
		.mockImplementation(async (draft) => draft);
	const trash = vi.spyOn(items, 'trash').mockResolvedValue(undefined);
	await mountView();
	q('[data-testid=duplicate-preview]')!.click();
	await flushPromises();
	q('[data-testid=duplicate-merge]')!.click();
	await flushPromises();
	expect(q('[data-testid=duplicate-error]')).not.toBeNull();
	expect(trash).not.toHaveBeenCalled();

	q('[data-testid=duplicate-merge]')!.click();
	await flushPromises();
	const [draft, base] = save.mock.calls[1];
	expect(draft.id).toBe('new');
	expect(base).toEqual(
		login('Mail (2)', 'two', [field('pin', 'concealed', '42')])
	);
	const values = draft.item.sections.flatMap((s) =>
		s.fields.map((f) => f.value)
	);
	for (const v of ['two', '42', 'one', 'three']) expect(values).toContain(v);
	expect(trash.mock.calls).toEqual([['old'], ['other']]);
	expect(q('[data-testid=duplicates-merged]')!.textContent).toContain(
		'Merged.'
	);
});

test('items of another vault, of a read-only vault or shared with me are no duplicates here', async () => {
	const items = useItemsStore();
	items.items.clear();
	items.vaults.push({ ...items.vaults[0], id: 'v2', role: 'read' });
	put('a', login('A', 'x'), '2026-01-01T00:00:00Z');
	put('b', login('B', 'x'), '2026-01-01T00:00:00Z', 'v2');
	put('c', login('C', 'x'), '2026-01-01T00:00:00Z', 'v2');
	put('d', login('D', 'x'), '2026-01-01T00:00:00Z');
	items.shared.set('d', {
		role: 'write',
		orgId: null,
		sharedBy: 'u2',
		sharer: { name: 'Bob', email: 'b@x', publicKey: '' },
	});
	await mountView();
	expect(qa('[data-testid=duplicate-group]')).toHaveLength(0);
	expect(q('[data-testid=duplicates-none]')).not.toBeNull();
});
