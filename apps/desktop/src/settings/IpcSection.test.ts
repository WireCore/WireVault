import { afterEach, beforeEach, expect, test } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import IpcSection from './IpcSection.vue';
import type { AgentStatus } from '../agent/agentStore';
import { ipc } from '../ipc/ipcStore';
import { i18n } from '../i18n';

const ADDRESS = '/run/user/1000/wirevault/desktop.sock';
let enabled: boolean[];
let status: (on: boolean) => AgentStatus;

beforeEach(() => {
	localStorage.clear();
	i18n.global.locale.value = 'de';
	enabled = [];
	status = (on) => ({ running: on, address: ADDRESS, error: null });
	mockIPC((cmd, args) => {
		if (cmd !== 'ipc_enable') return;
		const on = (args as { on: boolean }).on;
		enabled.push(on);
		return status(on);
	});
	ipc.status = status(false);
	ipc.enabled = false;
});
afterEach(() => {
	clearMocks();
	document.body.innerHTML = '';
});

async function mountSection() {
	const page = mount(IpcSection, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	await flushPromises();
	return page;
}

test('off by default; switched on it runs and shows its address; off again it stops', async () => {
	const page = await mountSection();
	expect(page.find('h2').text()).toBe('Programme auf diesem Rechner');
	expect(page.text()).toContain('Passkeys');
	expect(page.find('[data-testid="ipc-address"]').exists()).toBe(false);
	await page.get('[data-testid="ipc-enabled"]').trigger('click');
	await flushPromises();
	expect(enabled).toEqual([true]);
	expect(localStorage.getItem('wirevault:ipc:enabled')).toBe('1');
	expect(page.get('[data-testid="ipc-address"]').text()).toContain(ADDRESS);
	await page.get('[data-testid="ipc-enabled"]').trigger('click');
	await flushPromises();
	expect(enabled).toEqual([true, false]);
	expect(localStorage.getItem('wirevault:ipc:enabled')).toBeNull();
	expect(page.find('[data-testid="ipc-address"]').exists()).toBe(false);
	page.unmount();
});

test('a running app or a file in the way is reported with the address', async () => {
	for (const [error, text] of [
		['in_use', 'andere WireVault-App'],
		['foreign', 'nicht von WireVault'],
	] as const) {
		status = (on) => ({
			running: false,
			address: ADDRESS,
			error: on ? error : null,
		});
		ipc.status = status(false);
		ipc.enabled = false;
		const page = await mountSection();
		await page.get('[data-testid="ipc-enabled"]').trigger('click');
		await flushPromises();
		const alert = page.get('[data-testid="ipc-error"]').text();
		expect(alert).toContain(ADDRESS);
		expect(alert).toContain(text);
		page.unmount();
	}
});
