import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import type { PendingEntry } from '@wirevault/client/lib/pendingQueue';
import { useItemsStore } from '@wirevault/client/stores/items';
import PendingChanges from './PendingChanges.vue';
import { i18n } from './i18n';

const entry = (id: string, over: Partial<PendingEntry>): PendingEntry => ({
	id,
	kind: 'update',
	itemId: id,
	vaultId: 'v1',
	revision: 3,
	body: { data: 'wv1.xc20p.a.b', schemaVersion: 1 },
	...over,
});

beforeEach(() => {
	setActivePinia(createPinia());
	i18n.global.locale.value = 'de';
});
afterEach(() => {
	document.body.innerHTML = '';
});

const mountIt = () =>
	mount(PendingChanges, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});

test('an error that may pass offers "Erneut versuchen" first and "Verwerfen" beside it, a lasting one "Verwerfen" only', async () => {
	const items = useItemsStore();
	const flush = vi.spyOn(items, 'flushPending').mockResolvedValue();
	const discard = vi.spyOn(items, 'discardPending').mockResolvedValue();
	items.pending = [
		entry('busy', { error: 'S-ERR', retryable: true }),
		entry('refused', { error: 'A-NATR' }),
		entry('waiting', {}),
	];
	const page = mountIt();
	await flushPromises();
	const rows = page.findAll('[data-testid="pending-entry"]');
	expect(rows[0].text()).toContain('gerade nicht angenommen');
	// Trying again comes first; an entry that keeps failing can still go.
	const actions = rows[0].findAll('button');
	expect(actions.map((b) => b.attributes('data-testid'))).toEqual([
		'pending-retry',
		'pending-drop',
	]);
	expect(rows[1].text()).toContain('abgelehnt');
	expect(rows[1].find('[data-testid="pending-retry"]').exists()).toBe(false);
	expect(rows[2].find('button').exists()).toBe(false);

	await rows[0].get('[data-testid="pending-retry"]').trigger('click');
	expect(flush).toHaveBeenCalledOnce();
	await rows[1].get('[data-testid="pending-drop"]').trigger('click');
	expect(discard).toHaveBeenCalledWith('refused');
	await rows[0].get('[data-testid="pending-drop"]').trigger('click');
	expect(discard).toHaveBeenLastCalledWith('busy');
});

test('dismissing a merge note goes through the store, which keeps it stored', async () => {
	const items = useItemsStore();
	const dismiss = vi.spyOn(items, 'dismissConflict').mockResolvedValue();
	items.conflicts = new Map([['i1', ['title']]]);
	const page = mountIt();
	await flushPromises();
	await page
		.get('[data-testid="pending-conflict"]')
		.get('button')
		.trigger('click');
	expect(dismiss).toHaveBeenCalledWith('i1');
});
