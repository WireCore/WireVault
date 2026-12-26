import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { useItemsStore } from '@wirevault/client/stores/items';
import AgentApproval from './AgentApproval.vue';
import { agent, type AgentRequest } from './agentStore';
import { i18n } from '../i18n';

const certificate = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { sshCertificate: certificate },
}));
vi.mock('./agentStore', async (original) => ({
	...(await original<typeof import('./agentStore')>()),
	answer: vi.fn(async () => {}),
}));
const { answer } = await import('./agentStore');

const PLAIN =
	'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n-----END OPENSSH PRIVATE KEY-----\n';

const request = (over: Partial<AgentRequest> = {}): AgentRequest => ({
	requestId: 7,
	itemId: 'i1',
	fieldId: 'key',
	process: { pid: 4242, name: 'ssh', path: '/usr/bin/ssh' },
	host: 'SHA256:hostfp',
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
					type: 'sshKey',
					templateVersion: 1,
					title: 'Server-Schlüssel',
					sections: [
						{
							id: 's',
							label: null,
							fields: [
								{
									id: 'key',
									type: 'sshKey',
									role: null,
									label: null,
									value: {
										privateKey: PLAIN,
										publicKey: 'ssh-ed25519 AAAA',
										fingerprint: 'SHA256:keyfp',
										keyType: 'ssh-ed25519',
										comment: '',
									},
								},
							],
						},
					],
				},
			},
		],
	]);
	agent.settings = { offered: [], always: [], hosts: {} };
	agent.request = null;
});
afterEach(() => {
	clearMocks();
	certificate.mockReset();
	document.body.innerHTML = '';
	vi.mocked(answer).mockClear();
});

const q = (sel: string) => document.body.querySelector<HTMLElement>(sel);

async function shown(over: Partial<AgentRequest> = {}) {
	const page = mount(AgentApproval, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	agent.request = request(over);
	await flushPromises();
	return page;
}

test('shows the key, its fingerprint, the process and the host with its name', async () => {
	agent.settings.hosts = { 'SHA256:hostfp': 'git.example' };
	const page = await shown();
	const text = document.body.textContent;
	for (const part of [
		'Server-Schlüssel',
		'SHA256:keyfp',
		'ssh',
		'4242',
		'/usr/bin/ssh',
		'git.example',
		'SHA256:hostfp',
	])
		expect(text).toContain(part);
	page.unmount();
});

test('"mit Zertifikat" shows only for a valid certificate, as Rust offers only that', async () => {
	certificate.mockResolvedValue({ status: 'valid' });
	const without = await shown();
	expect(document.body.textContent).not.toContain('mit Zertifikat');
	expect(certificate).not.toHaveBeenCalled();
	without.unmount();
	const field = useItemsStore().items.get('i1')!.item.sections[0].fields[0];
	(field.value as { certificate?: string }).certificate =
		'ssh-ed25519-cert-v01@openssh.com AAAA';
	const valid = await shown();
	expect(certificate).toHaveBeenCalled();
	expect(document.body.textContent).toContain('mit Zertifikat');
	valid.unmount();
	certificate.mockResolvedValue({ status: 'expired' });
	const expired = await shown();
	expect(document.body.textContent).not.toContain('mit Zertifikat');
	expired.unmount();
});

test('a request through a forwarded agent says so, others do not', async () => {
	const plain = await shown();
	expect(document.body.textContent).not.toContain('Weiterleitung');
	plain.unmount();
	const forwarded = await shown({ forwarded: true });
	expect(document.body.textContent).toContain('Weiterleitung');
	expect(document.body.textContent).toContain(
		'weitergeleiteten Agent (ssh -A)'
	);
	forwarded.unmount();
});

test('four answers; each button gives its decision', async () => {
	for (const [id, decision] of [
		['agent-once', 'once'],
		['agent-until-lock', 'untilLock'],
		['agent-always', 'always'],
		['agent-deny', 'deny'],
	]) {
		const page = await shown();
		q(`[data-testid="${id}"]`)!.click();
		// With the id of the request the dialog showed.
		expect(answer).toHaveBeenLastCalledWith(decision, 7);
		page.unmount();
	}
});

test('without a host: no "immer für diesen Host", and the host is named unknown', async () => {
	const page = await shown({
		host: null,
		process: { pid: null, name: null, path: null },
	});
	expect(q('[data-testid="agent-always"]')).toBeNull();
	expect(q('[data-testid="agent-once"]')).not.toBeNull();
	expect(document.body.textContent).toContain('kein Host bekannt');
	expect(document.body.textContent).toContain('unbekannt');
	page.unmount();
});

test('the focus is on the dialog, not on an action: Enter right after it opens approves nothing', async () => {
	const page = await shown();
	await new Promise((done) => setTimeout(done, 100));
	const focused = document.activeElement as HTMLElement;
	expect(focused.dataset.testid).toBe('agent-approval');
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
	const page = mount(AgentApproval, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	await flushPromises();
	expect(q('[data-testid="agent-once"]')).toBeNull();
	page.unmount();
});
