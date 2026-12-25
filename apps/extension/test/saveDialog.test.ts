// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { expect, test, vi } from 'vitest';
import { i18n } from '../utils/i18n';
import type { Offer } from '../utils/saving';
import SaveDialog from '../components/SaveDialog.vue';

// The click gate is not under test here: every click counts as the user's.
vi.mock('../utils/clickGate', () => ({ useClickGate: () => () => true }));

const offer: Offer = {
	id: 'c1',
	kind: 'save',
	host: 'bank.example',
	user: 'ann',
	sent: 'ann',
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

const mountWith = (shown: Offer) =>
	mount(SaveDialog, {
		props: { offer: shown },
		global: { plugins: [i18n] },
	});
// What a page could measure of the dialog (it cannot read the closed shadow
// root, but it can probe where the dialog covers the page): its boxes.
const boxes = (dialog: ReturnType<typeof mountWith>) =>
	dialog
		.findAll('*')
		// A closed select draws none of its options.
		.filter((e) => e.element.tagName !== 'OPTION')
		.map(
			(e) =>
				`${e.element.tagName}.${e
					.classes()
					.filter((c) => c !== 'invisible')
					.join('.')}`
		);

test('save and update questions are the same size: whether an entry exists does not show', () => {
	const update: Offer = {
		id: 'c2',
		kind: 'update',
		host: 'b',
		user: 'ann',
		sent: 'ann',
		several: false,
	};
	const two: Offer = {
		...offer,
		vaults: [
			...(offer.kind === 'save' ? offer.vaults : []),
			{ id: 'o', name: 'Org' },
		],
	};
	const shape = (o: Offer) => boxes(mountWith(o));
	// One vault: neither question has the vault row, nor a gap for it.
	const one = shape(offer);
	expect(shape(update)).toEqual(one);
	expect(shape({ ...update, downgrade: 'regex' })).toEqual(one);
	expect(mountWith(offer).find('[data-testid="save-vault"]').exists()).toBe(
		false
	);
	// Several: the save question chooses, the update keeps the row's place.
	const several = shape(two);
	expect(several).not.toEqual(one);
	expect(shape({ ...update, several: true })).toEqual(several);
	const hidden = (o: Offer) =>
		!!mountWith(o)
			.find('[data-testid="save-vault"]')
			.element.closest('.invisible');
	expect(hidden(two)).toBe(false);
	expect(hidden({ ...update, several: true })).toBe(true);
});

test('an update of a regex entry from an http page asks first, then updates on the next click', async () => {
	const dialog = mountWith({
		id: 'c3',
		kind: 'update',
		downgrade: 'regex',
		host: 'bank.example',
		user: 'ann',
		sent: 'ann',
		several: false,
	});
	const confirm = () =>
		dialog.find('[data-testid="save-confirm"]').trigger('click');
	expect(dialog.find('[data-testid="save-downgrade"]').exists()).toBe(false);
	await confirm();
	expect(dialog.emitted('save')).toBeUndefined();
	expect(dialog.find('[data-testid="save-downgrade"]').text()).toContain(
		'pattern'
	);
	await confirm();
	expect(dialog.emitted('save')).toEqual([['']]);
});

test('the close button dismisses like "not now"', async () => {
	const dialog = mount(SaveDialog, {
		props: { offer },
		global: { plugins: [i18n] },
	});
	await dialog.find('button[aria-label="Close"]').trigger('click');
	expect(dialog.emitted('dismiss')).toHaveLength(1);
});

test('a long host and user name without spaces wrap inside the dialog and keep their full text', () => {
	const long = 'a'.repeat(200);
	const dialog = mountWith({ ...offer, host: `${long}.example`, user: long });
	const user = dialog.find('[data-testid="save-user"]');
	expect(user.classes()).toContain('break-all');
	expect(user.attributes('title')).toBe(long);
	expect(dialog.find('[data-testid="save-host"]').attributes('title')).toBe(
		`${long}.example`
	);
	expect(dialog.classes()).toContain('max-w-[calc(100vw-2rem)]');
});
