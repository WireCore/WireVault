import { beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import en from '../../locales/en.json';

const ui = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@wirecore/wirelayer-vue', async (original) => ({
	...(await original<object>()),
	confirm: ui.confirm,
}));
vi.mock('../../lib/authClient', () => ({ authClient: {} }));
vi.mock('../../lib/reauth', () => ({ reauthenticate: vi.fn() }));
vi.mock('../../crypto/cryptoApi', () => ({ cryptoApi: {} }));

import LockedVaults from './LockedVaults.vue';
import ReauthPrompt from '../auth/ReauthPrompt.vue';
import { useItemsStore } from '../../stores/items';
import { useVaultStore } from '../../stores/vault';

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
	expect(row.text()).toContain('Private vault (3 items)');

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
	for (const code of ['VA-NF', 'F-NF', 'IT-NF', 'K-NF', 'K-SET']) {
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
