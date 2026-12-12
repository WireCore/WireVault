// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { i18n } from '../utils/i18n';
import type { Offer } from '../utils/saving';
import SaveDialog from '../components/SaveDialog.vue';

// The click gate is not under test here: every click counts as the user's.
vi.mock('../utils/clickGate', () => ({ useClickGate: () => () => true }));

const offer: Offer = {
	kind: 'save',
	host: 'bank.example',
	user: 'ann',
	vaults: [{ id: 'p', name: 'Private' }],
	vault: 'p',
};

test('a double click saves once; the question again (refused, changed) takes a click again', async () => {
	const dialog = mount(SaveDialog, {
		props: { offer },
		global: { plugins: [i18n] },
	});
	const click = (id: string) =>
		dialog.find(`[data-testid="${id}"]`).trigger('click');
	await click('save-confirm');
	await click('save-confirm');
	await click('save-never');
	expect(dialog.emitted('save')).toEqual([['p']]);
	expect(dialog.emitted('never')).toBeUndefined();

	await dialog.setProps({
		offer: { ...offer, error: { code: 'WC-LIM' } },
	});
	await click('save-confirm');
	expect(dialog.emitted('save')).toHaveLength(2);
});
