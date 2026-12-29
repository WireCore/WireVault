import { afterEach, beforeEach, expect, test } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { useItemsStore } from '@wirevault/client/stores/items';
import McpSection from './McpSection.vue';
import { i18n } from '../i18n';
import { itemOf } from './mcpLog';

const line = (over: object) =>
	JSON.stringify({
		time: 1_798_000_000,
		client: 'claude-code',
		tool: 'search_items',
		references: [],
		outcome: 'ok',
		...over,
	});

beforeEach(() => {
	setActivePinia(createPinia());
	i18n.global.locale.value = 'de';
});
afterEach(() => clearMocks());

async function mountWith(log: () => string) {
	mockIPC((cmd) => (cmd === 'mcp_log' ? log() : undefined));
	const page = mount(McpSection, { global: { plugins: [i18n] } });
	await flushPromises();
	return page;
}

test('the programs and their calls, newest first, with the title of the entry', async () => {
	const items = useItemsStore();
	items.items.set('i1', { id: 'i1', item: { title: 'GitHub' } } as never);
	const page = await mountWith(() =>
		[
			line({ client: 'cursor' }),
			'not json',
			line({ time: 1_798_000_060 }),
			line({
				time: 1_798_000_120,
				tool: 'run_with_secrets',
				command: 'npm',
				references: ['wv://v1/i1/password', 'wv://v1/i1/username'],
				outcome: 'error',
				code: 6,
			}),
			'',
		].join('\n')
	);
	const texts = (id: string) =>
		page.findAll(`[data-testid="${id}"]`).map((e) => e.text());
	expect(texts('mcp-client')).toHaveLength(2);
	expect(texts('mcp-client')[0]).toMatch(/claude-code.*2 Zugriffe/);
	expect(texts('mcp-call')).toHaveLength(3);
	expect(texts('mcp-call')[0]).toMatch(
		/Befehl ausgeführt: npm.*fehlgeschlagen.*claude-code · GitHub$/s
	);
	await page.get('[data-testid="mcp-filter"]').setValue('cursor');
	expect(texts('mcp-call')).toHaveLength(1);
	page.unmount();
});

test('without a log it says how to set MCP up; an unreadable one is reported', async () => {
	const none = await mountWith(() => '');
	expect(none.find('[data-testid="mcp-none"]').exists()).toBe(true);
	expect(none.text()).toContain('"args": ["mcp"]');
	none.unmount();
	const broken = await mountWith(() => {
		throw new Error('permission denied');
	});
	expect(broken.find('[data-testid="mcp-error"]').exists()).toBe(true);
	broken.unmount();
});

test('the entry of a reference, also a name with escapes', () => {
	expect(itemOf('wv://v/Mein%20Server/password')).toBe('Mein Server');
	expect(itemOf('wv://v/100%/password')).toBe('100%');
	expect(itemOf('broken')).toBe('');
});
