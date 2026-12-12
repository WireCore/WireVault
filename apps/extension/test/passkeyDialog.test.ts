// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { i18n } from '../utils/i18n';
import type { PasskeyAsk } from '../utils/passkeys';
import PasskeyDialog from '../components/PasskeyDialog.vue';

// The click gate is not under test here: every click counts as the user's.
vi.mock('../utils/clickGate', () => ({ useClickGate: () => () => true }));

const create: PasskeyAsk = {
	kind: 'create',
	host: 'bank.example',
	user: 'ann',
	targets: [],
};

test('a double click saves once; the question again (refused) takes a click again', async () => {
	const dialog = mount(PasskeyDialog, {
		props: { ask: create },
		global: { plugins: [i18n] },
	});
	const click = (id: string) =>
		dialog.find(`[data-testid="${id}"]`).trigger('click');
	await click('passkey-confirm');
	await click('passkey-confirm');
	await click('passkey-off');
	expect(dialog.emitted('pick')).toEqual([['new']]);
	expect(dialog.emitted('off')).toBeUndefined();

	await dialog.setProps({ ask: { ...create, error: { code: 'WC-LIM' } } });
	await click('passkey-confirm');
	expect(dialog.emitted('pick')).toHaveLength(2);
	dialog.unmount();
});

test('a sign-in from the list and "never on this site" answer once too', async () => {
	const dialog = mount(PasskeyDialog, {
		props: {
			ask: {
				kind: 'get',
				host: 'bank.example',
				passkeys: [
					{ id: 'a', user: 'ann', title: 'Bank' },
					{ id: 'b', user: 'bob', title: 'Bank' },
				],
			},
		},
		global: { plugins: [i18n] },
	});
	const items = dialog.findAll('[data-testid="passkey-item"]');
	await items[0].trigger('click');
	await items[1].trigger('click');
	expect(dialog.emitted('pick')).toEqual([['a']]);
	dialog.unmount();

	const off = mount(PasskeyDialog, {
		props: { ask: create },
		global: { plugins: [i18n] },
	});
	await off.find('[data-testid="passkey-off"]').trigger('click');
	await off.find('[data-testid="passkey-off"]').trigger('click');
	await off.find('[data-testid="passkey-confirm"]').trigger('click');
	expect(off.emitted('off')).toHaveLength(1);
	expect(off.emitted('pick')).toBeUndefined();
	off.unmount();
});
