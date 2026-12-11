import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import en from '../../locales/en.json';
import de from '../../locales/de.json';

const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: {} }));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('@wirevault/client/lib/keysApi', () => ({}));

import RotationStatus from './RotationStatus.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useRotationStore } from '@wirevault/client/stores/rotation';

const apiError = (code: string) =>
	Object.assign(new Error(code), { code, status: 409 });
const itemError = (itemId: string, vaultId = 'v1') =>
	Object.assign(new Error('ROTATION_ITEM'), { itemId, vaultId });
// The store keeps one error per subject; the tests set it directly.
const fail = (error: unknown, kind = 'vault', id = 'v1') => {
	const rotation = useRotationStore();
	rotation.errors.set(`${kind}:${id}`, error);
};

const mountIt = async (props: Record<string, unknown>, locale = 'en') => {
	const w = mount(RotationStatus, {
		props: props as never,
		global: {
			plugins: [
				createI18n({ legacy: false, locale, messages: { en, de } }),
			],
		},
	});
	await flushPromises();
	return w;
};

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useRotationStore().run = vi.fn().mockResolvedValue(undefined);
	ui.confirm.mockResolvedValue(true);
});

test('nothing to show while nothing is due', async () => {
	const w = await mountIt({ kind: 'vault', id: 'v1' });
	expect(w.text()).toBe('');
});

test.each([
	['org', 'o1'],
	['team', 't1'],
	['vault', 'v1'],
] as const)(
	'%s: pending, running with progress, running elsewhere',
	async (kind, id) => {
		const rotation = useRotationStore();
		const w = await mountIt({ kind, id, stale: true });
		expect(w.get('[data-testid="rotation-status"]').text()).toBe(
			en.rotation.pending
		);
		rotation.progress = { kind, id: 'other', done: 1, total: 2 };
		await flushPromises();
		expect(w.get('[data-testid="rotation-status"]').text()).toBe(
			en.rotation.pending
		);
		rotation.progress = { kind, id, done: 3, total: 10 };
		await flushPromises();
		expect(w.get('[data-testid="rotation-status"]').text()).toBe(
			'Rotation running (3/10)'
		);
		rotation.progress = null;
		await w.setProps({ rotating: true });
		expect(w.get('[data-testid="rotation-status"]').text()).toBe(
			en.rotation.running
		);
	}
);

test('the german texts exist', async () => {
	const w = await mountIt({ kind: 'vault', id: 'v1', stale: true }, 'de');
	expect(w.text()).toBe(de.rotation.pending);
});

test('a failed rotation shows its error with a retry button', async () => {
	const rotation = useRotationStore();
	fail(new Error('ROTATION_KEY_MISSING'));
	const w = await mountIt({ kind: 'vault', id: 'v1', showError: true });
	expect(w.get('[data-testid="rotation-error"]').text()).toContain(
		en.errors.ROTATION_KEY_MISSING
	);
	await w.get('[data-testid="rotation-retry"]').trigger('click');
	expect(rotation.run).toHaveBeenCalled();
	fail(apiError('RO-VER'));
	await flushPromises();
	expect(w.get('[data-testid="rotation-error"]').text()).toContain(
		en.errors['RO-VER']
	);
	// Not asked for: no error.
	const quiet = await mountIt({ kind: 'vault', id: 'v1' });
	expect(quiet.find('[data-testid="rotation-error"]').exists()).toBe(false);
});

test('a blocking item is named and a manager can delete it permanently', async () => {
	const rotation = useRotationStore();
	const items = useItemsStore();
	items.vaults = [{ id: 'v1', role: 'manage' }] as never;
	items.items.set('i1', {
		id: 'i1',
		vaultId: 'v1',
		revision: 3,
		deletedAt: null,
		item: { title: 'Router login' },
	} as never);
	items.trash = vi.fn().mockResolvedValue(undefined);
	items.purge = vi.fn().mockResolvedValue(undefined);
	fail(itemError('i1'));
	const w = await mountIt({ kind: 'vault', id: 'v1', showError: true });
	expect(w.get('[data-testid="rotation-error"]').text()).toContain(
		'Router login'
	);
	await w.get('[data-testid="rotation-purge"]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalled();
	// Only items in the trash can be purged.
	expect(items.trash).toHaveBeenCalledWith('i1');
	expect(items.purge).toHaveBeenCalledWith('i1');
	expect(rotation.run).toHaveBeenCalled();
});

test('an item that does not open is named by id; non-managers cannot delete it', async () => {
	const items = useItemsStore();
	items.vaults = [{ id: 'v1', role: 'write' }] as never;
	items.unreadable.set('i9', { revision: 1, deletedAt: '2026-01-01' });
	fail(itemError('i9'));
	const w = await mountIt({ kind: 'vault', id: 'v1', showError: true });
	expect(w.get('[data-testid="rotation-error"]').text()).toContain('i9');
	expect(w.find('[data-testid="rotation-purge"]').exists()).toBe(false);
	items.vaults = [{ id: 'v1', role: 'manage' }] as never;
	items.trash = vi.fn();
	items.purge = vi.fn().mockResolvedValue(undefined);
	await flushPromises();
	await w.get('[data-testid="rotation-purge"]').trigger('click');
	await flushPromises();
	// Already in the trash.
	expect(items.trash).not.toHaveBeenCalled();
	expect(items.purge).toHaveBeenCalledWith('i9');
});

test('an error of another subject, or an item of another vault, is neither shown nor purgeable here', async () => {
	const items = useItemsStore();
	items.vaults = [
		{ id: 'v1', role: 'manage' },
		{ id: 'v2', role: 'manage' },
	] as never;
	items.trash = vi.fn();
	items.purge = vi.fn();
	// RO-RUN of vault v2 does not show on vault v1.
	fail(apiError('RO-RUN'), 'vault', 'v2');
	const other = await mountIt({ kind: 'vault', id: 'v1', showError: true });
	expect(other.find('[data-testid="rotation-error"]').exists()).toBe(false);
	// A blocking item of v2 (even if wrongly stored under v1): no error, no purge.
	fail(itemError('i1', 'v2'), 'vault', 'v1');
	const w = await mountIt({ kind: 'vault', id: 'v1', showError: true });
	expect(w.find('[data-testid="rotation-error"]').exists()).toBe(false);
	expect(w.find('[data-testid="rotation-purge"]').exists()).toBe(false);
});

test('the confirm names the item; without manage on this vault there is no purge', async () => {
	const items = useItemsStore();
	items.vaults = [{ id: 'v1', role: 'manage' }] as never;
	items.items.set('i1', {
		id: 'i1',
		vaultId: 'v1',
		revision: 1,
		deletedAt: '2026-01-01',
		item: { title: 'Router login' },
	} as never);
	items.purge = vi.fn().mockResolvedValue(undefined);
	fail(itemError('i1'));
	const w = await mountIt({ kind: 'vault', id: 'v1', showError: true });
	await w.get('[data-testid="rotation-purge"]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			description: expect.stringContaining('Router login') as string,
		})
	);
	items.vaults = [{ id: 'v1', role: 'write' }] as never;
	await flushPromises();
	expect(w.find('[data-testid="rotation-purge"]').exists()).toBe(false);
});
