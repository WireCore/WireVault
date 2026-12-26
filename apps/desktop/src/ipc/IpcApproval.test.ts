import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { useItemsStore } from '@wirevault/client/stores/items';
import IpcApproval from './IpcApproval.vue';
import { ipc, type IpcRequest } from './ipcStore';
import { i18n } from '../i18n';

vi.mock('./ipcStore', async (original) => ({
	...(await original<typeof import('./ipcStore')>()),
	answer: vi.fn(async () => {}),
}));
const { answer } = await import('./ipcStore');

const request = (over: Partial<IpcRequest> = {}): IpcRequest => ({
	requestId: 7,
	op: 'read',
	itemId: 'i1',
	fieldId: 'pin',
	process: { pid: 4242, name: 'wirevault', path: '/usr/bin/wirevault' },
	...over,
});

beforeEach(() => {
	setActivePinia(createPinia());
	mockIPC(() => {});
	i18n.global.locale.value = 'de';
	useItemsStore().items = new Map([
		[
			'i1',
			{
				id: 'i1',
				vaultId: 'v1',
				revision: 1,
				deletedAt: null,
				updatedAt: '',
				item: {
					type: 'login',
					templateVersion: 1,
					title: 'Firmen-Mail',
					sections: [
						{
							id: 's',
							label: null,
							fields: [
								{
									id: 'pin',
									type: 'concealed',
									role: null,
									label: 'Geheime PIN',
									value: 'secret-pin',
								},
							],
						},
					],
				},
			},
		],
	]);
	ipc.request = null;
});
afterEach(() => {
	clearMocks();
	document.body.innerHTML = '';
	vi.mocked(answer).mockClear();
});

const q = (sel: string) => document.body.querySelector<HTMLElement>(sel);

async function shown(over: Partial<IpcRequest> = {}) {
	const page = mount(IpcApproval, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	ipc.request = request(over);
	await flushPromises();
	return page;
}

test('a read shows the process, its path, the item and the field, never the value', async () => {
	const page = await shown();
	const text = document.body.textContent;
	for (const part of [
		'wirevault',
		'4242',
		'/usr/bin/wirevault',
		'Firmen-Mail',
		'Geheime PIN',
		'nur für diesen Eintrag und dieses Programm',
	])
		expect(text).toContain(part);
	expect(text).not.toContain('secret-pin');
	page.unmount();
});

test('a list shows what it hands out', async () => {
	const page = await shown({ op: 'list', itemId: null, fieldId: null });
	const text = document.body.textContent;
	expect(text).toContain('ohne Werte');
	expect(text).toContain('Listen dieses Programms');
	expect(text).not.toContain('Firmen-Mail');
	page.unmount();
});

test('three answers; each button gives its decision with the shown id', async () => {
	for (const [id, decision] of [
		['ipc-once', 'once'],
		['ipc-until-lock', 'untilLock'],
		['ipc-deny', 'deny'],
	]) {
		const page = await shown();
		q(`[data-testid="${id}"]`)!.click();
		expect(answer).toHaveBeenLastCalledWith(decision, 7);
		page.unmount();
	}
});

test('without a known path: no "Bis zum Sperren", and the process is named unknown', async () => {
	const page = await shown({
		process: { pid: null, name: null, path: null },
	});
	expect(q('[data-testid="ipc-until-lock"]')).toBeNull();
	expect(q('[data-testid="ipc-once"]')).not.toBeNull();
	expect(document.body.textContent).toContain('unbekannt');
	page.unmount();
});

test('a read for the MCP server offers no "Bis zum Sperren"', async () => {
	const page = await shown({ purpose: 'mcp' });
	expect(q('[data-testid="ipc-until-lock"]')).toBeNull();
	expect(q('[data-testid="ipc-once"]')).not.toBeNull();
	page.unmount();
});

test('the focus is on the dialog, not on an action: Enter right after it opens approves nothing', async () => {
	const page = await shown();
	await new Promise((done) => setTimeout(done, 100));
	const focused = document.activeElement as HTMLElement;
	expect(focused.dataset.testid).toBe('ipc-approval');
	focused.dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
	);
	focused.dispatchEvent(
		new KeyboardEvent('keydown', { key: ' ', bubbles: true })
	);
	await flushPromises();
	expect(answer).not.toHaveBeenCalled();
	page.unmount();
});

test('nothing waits: no dialog', async () => {
	const page = mount(IpcApproval, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	await flushPromises();
	expect(q('[data-testid="ipc-once"]')).toBeNull();
	page.unmount();
});

test('pairing shows the browser and the code to compare; "Koppeln" or "Ablehnen", nothing until the lock', async () => {
	const page = await shown({
		op: 'extension.pair',
		itemId: null,
		fieldId: null,
		publicKey: 'pk',
		label: 'Firefox',
		code: '042137',
	});
	const text = document.body.textContent;
	for (const part of [
		'Browser-Extension koppeln?',
		'Firefox',
		'042 137',
		'Vergleiche den Code',
	])
		expect(text).toContain(part);
	// The code sits in an element with a role (output = status), so its
	// label is announced.
	const code = q('output')!;
	expect(code.getAttribute('aria-label')).toBe('042137');
	expect(code.textContent).toBe('042 137');
	expect(q('[data-testid="ipc-once"]')!.textContent).toContain(
		'Code stimmt, koppeln'
	);
	expect(q('[data-testid="ipc-until-lock"]')).toBeNull();
	q('[data-testid="ipc-once"]')!.click();
	expect(answer).toHaveBeenLastCalledWith('once', 7);
	page.unmount();
});

test('an unlock names the paired extension', async () => {
	const { extension } = await import('./extension');
	extension.settings.pairings = [
		{ id: 'p1', publicKey: 'pk', label: 'Chrome', pairedAt: '' },
	];
	const page = await shown({
		op: 'extension.unlock',
		itemId: null,
		fieldId: null,
		publicKey: 'pk',
	});
	const text = document.body.textContent;
	expect(text).toContain('Browser-Extension entsperren?');
	expect(text).toContain('Chrome');
	expect(q('[data-testid="ipc-once"]')!.textContent).toContain('Entsperren');
	expect(q('[data-testid="ipc-until-lock"]')).toBeNull();
	extension.settings.pairings = [];
	page.unmount();
});
