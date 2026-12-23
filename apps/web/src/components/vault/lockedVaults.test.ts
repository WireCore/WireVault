import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import { en } from '../../locales';

const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('../../lib/reauth', () => ({ reauthenticate: vi.fn() }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: {} }));

import LockedVaults from './LockedVaults.vue';
import ReauthPrompt from '../auth/ReauthPrompt.vue';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';

const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status });

function mountIt() {
	return mount(LockedVaults, {
		global: {
			plugins: [
				createI18n({ legacy: false, locale: 'en', messages: { en } }),
			],
			stubs: { ReauthPrompt: true },
		},
	});
}

beforeEach(() => {
	vi.resetAllMocks();
	setActivePinia(createPinia());
	useVaultStore().sealed = [
		{
			keyId: 1,
			publicKey: new Uint8Array(32),
			dataKeyWrap: null,
			createdAt: '2026-12-01T00:00:00Z',
			wraps: [],
		},
	];
	useItemsStore().locked = [{ id: 'v1', revision: 2, items: 3 }];
});

test('a locked private vault is deleted with its items after confirmation', async () => {
	const items = useItemsStore();
	const del = vi.spyOn(items, 'deleteLockedVault').mockResolvedValue();
	const wrapper = mountIt();
	const row = wrapper.find('[data-testid=locked-vault]');
	expect(row.text()).toContain('Private vault');
	expect(row.text()).toContain('3 items');

	ui.confirm.mockResolvedValueOnce(false);
	await row.find('button').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			description: en.locked.deleteBody.replace('{count}', '3'),
			status: 'danger',
		})
	);
	expect(del).not.toHaveBeenCalled();

	ui.confirm.mockResolvedValueOnce(true);
	await row.find('button').trigger('click');
	await flushPromises();
	expect(del).toHaveBeenCalledWith('v1');
});

test('restore shows a wrong secret only for the sealed key itself; giving up warns first and asks for the login password on A-RA', async () => {
	const vault = useVaultStore();
	const restore = vi
		.spyOn(vault, 'restoreSealed')
		.mockRejectedValueOnce(new Error('WRONG_SECRET'))
		.mockRejectedValue(new Error('DECRYPT_FAILED'));
	const drop = vi
		.spyOn(vault, 'dropSealed')
		.mockRejectedValueOnce(apiError('A-RA', 403))
		.mockResolvedValue();
	const wrapper = mountIt();
	await wrapper.find('input').setValue('old secret');
	await wrapper.find('[data-testid=locked-restore]').trigger('submit');
	await flushPromises();
	expect(restore).toHaveBeenCalledWith(1, 'old secret');
	expect(wrapper.text()).toContain(en.locked.wrongSecret);
	// A later step that does not open (e.g. the old data key) is not a wrong
	// secret.
	await wrapper.find('[data-testid=locked-restore]').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).not.toContain(en.locked.wrongSecret);
	expect(wrapper.text()).toContain(en.errors.generic);

	ui.confirm.mockResolvedValueOnce(true);
	await wrapper.find('[data-testid=locked-give-up]').trigger('click');
	await flushPromises();
	// The one confirmation names the locked private vaults it deletes.
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			description: `${en.locked.giveUpVaults.replace(
				'{vaults}',
				'Private vault (3 items)'
			)} ${en.locked.giveUpBody}`,
		})
	);
	expect(drop).toHaveBeenCalledWith(1);
	const prompt = wrapper.findComponent(ReauthPrompt);
	expect(prompt.exists()).toBe(true);
	prompt.vm.$emit('done');
	await flushPromises();
	expect(drop).toHaveBeenCalledTimes(2);
	expect(wrapper.findComponent(ReauthPrompt).exists()).toBe(false);
});

test('a restore that finds data changed on another device asks to try again', async () => {
	const restore = vi.spyOn(useVaultStore(), 'restoreSealed');
	const wrapper = mountIt();
	for (const code of ['VA-NF', 'F-NF', 'IT-NF', 'K-NF', 'K-SET', 'S-CF']) {
		restore.mockRejectedValueOnce(apiError(code, 404));
		await wrapper.find('input').setValue('old secret');
		await wrapper.find('[data-testid=locked-restore]').trigger('submit');
		await flushPromises();
		expect(wrapper.text()).toContain(en.locked.changed);
	}
	// The store's own K-NF (the sealed key is gone) as well.
	restore.mockRejectedValueOnce(new Error('K-NF'));
	await wrapper.find('[data-testid=locked-restore]').trigger('submit');
	await flushPromises();
	expect(wrapper.text()).toContain(en.locked.changed);
});

test('giving up the last key warns that own types and collections go too, also without another locked vault', async () => {
	const drop = vi.spyOn(useVaultStore(), 'dropSealed').mockResolvedValue();
	useItemsStore().locked = [{ id: 'd1', revision: 1, items: 2, data: true }];
	const wrapper = mountIt();
	// The data vault is not listed as a private vault.
	expect(wrapper.find('[data-testid=locked-vault]').exists()).toBe(false);

	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.find('[data-testid=locked-give-up]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenCalledWith(
		expect.objectContaining({
			description: `${en.locked.giveUpData} ${en.locked.giveUpBody}`,
		})
	);
	expect(drop).not.toHaveBeenCalled();

	// Next to a locked private vault, after the list of vaults.
	useItemsStore().locked.push({ id: 'v1', revision: 2, items: 3 });
	ui.confirm.mockResolvedValueOnce(false);
	await wrapper.find('[data-testid=locked-give-up]').trigger('click');
	await flushPromises();
	expect(ui.confirm).toHaveBeenLastCalledWith(
		expect.objectContaining({
			description: `${en.locked.giveUpVaults.replace(
				'{vaults}',
				'Private vault (3 items)'
			)} ${en.locked.giveUpData} ${en.locked.giveUpBody}`,
		})
	);
});

test('with two sealed keys each restore form names its key date', async () => {
	useVaultStore().sealed = [
		...useVaultStore().sealed,
		{
			keyId: 2,
			publicKey: new Uint8Array(32),
			dataKeyWrap: null,
			createdAt: '2026-11-01T00:00:00Z',
			wraps: [],
		},
	];
	const wrapper = mountIt();
	const forms = wrapper.findAll('[data-testid=locked-restore]');
	expect(forms).toHaveLength(2);
	for (const f of forms) expect(f.text()).toContain(en.locked.oldKey);
	expect(wrapper.get('[data-testid=locked-vault]').text()).toContain(
		'3 items'
	);
	expect(wrapper.get('[data-testid=locked-vault]').text()).not.toContain(
		'old key from'
	);
});
