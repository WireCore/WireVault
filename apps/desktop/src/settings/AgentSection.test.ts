import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import AgentSection from './AgentSection.vue';
import de from '@web/locales/de.json';
import { agent, type AgentStatus } from '../agent/agentStore';
import { i18n } from '../i18n';
import { resetForTests, session } from '../session';

const crypto = vi.hoisted(() => ({ sshCertificate: vi.fn() }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: crypto }));

const PLAIN =
	'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ\n-----END OPENSSH PRIVATE KEY-----\n';

const key = (
	id: string,
	title: string,
	certificate?: string
): DecryptedItem => ({
	id,
	vaultId: 'v1',
	revision: 1,
	deletedAt: null,
	updatedAt: '',
	item: {
		type: 'sshKey',
		templateVersion: 1,
		title,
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
							fingerprint: `SHA256:${id}`,
							keyType: 'ssh-ed25519',
							comment: '',
							...(certificate ? { certificate } : {}),
						},
					},
				],
			},
		],
	},
});

let enabled: boolean[];
let status: (on: boolean) => AgentStatus;
const stored = () =>
	JSON.parse(
		localStorage.getItem('wirevault:agent:https://vault.example|u1') ?? '{}'
	) as typeof agent.settings;

beforeEach(() => {
	setActivePinia(createPinia());
	resetForTests();
	localStorage.clear();
	Object.assign(session, {
		state: 'connected',
		server: 'https://vault.example',
		userId: 'u1',
	});
	i18n.global.locale.value = 'de';
	enabled = [];
	status = (on) => ({
		running: on,
		address: '/run/user/1000/wirevault/ssh-agent.sock',
		error: null,
	});
	mockIPC((cmd, args) => {
		if (cmd !== 'agent_enable') return;
		const on = (args as { on: boolean }).on;
		enabled.push(on);
		return status(on);
	});
	agent.status = status(false);
	agent.settings = { offered: [], always: [], hosts: {} };
	useItemsStore().items = new Map(
		[key('i1', 'GitHub'), key('i2', 'Server')].map((i) => [i.id, i])
	);
});
afterEach(() => {
	clearMocks();
	document.body.innerHTML = '';
});

async function mountSection() {
	const page = mount(AgentSection, {
		attachTo: document.body,
		global: { plugins: [i18n] },
	});
	await flushPromises();
	return page;
}

const button = (
	page: Awaited<ReturnType<typeof mountSection>>,
	label: string
) => page.findAll('button').find((b) => b.text() === label)!;

test('off by default; switched on it runs and shows the lines for ssh; off again it stops', async () => {
	const page = await mountSection();
	expect(page.find('h2').text()).toBe('SSH-Agent');
	expect(page.text()).not.toContain('SSH_AUTH_SOCK');
	await page.get('[data-testid="agent-enabled"]').trigger('click');
	await flushPromises();
	expect(enabled).toEqual([true]);
	expect(page.text()).toContain(
		'export SSH_AUTH_SOCK=/run/user/1000/wirevault/ssh-agent.sock'
	);
	expect(page.text()).toContain(
		'IdentityAgent /run/user/1000/wirevault/ssh-agent.sock'
	);
	await page.get('[data-testid="agent-enabled"]').trigger('click');
	await flushPromises();
	expect(enabled).toEqual([true, false]);
	expect(page.text()).not.toContain('SSH_AUTH_SOCK');
	page.unmount();
});

test('the Windows pipe gets its PowerShell line', async () => {
	agent.status = {
		running: true,
		address: '\\\\.\\pipe\\wirevault-ssh-agent',
		error: null,
	};
	const page = await mountSection();
	expect(page.text()).toContain(
		'$env:SSH_AUTH_SOCK="\\\\.\\pipe\\wirevault-ssh-agent"'
	);
	expect(page.text()).toContain(
		'IdentityAgent \\\\.\\pipe\\wirevault-ssh-agent'
	);
	page.unmount();
});

test('a file in the way or a running agent is reported', async () => {
	status = (on) => ({
		running: false,
		address: '/run/user/1000/wirevault/ssh-agent.sock',
		error: on ? 'foreign' : null,
	});
	const page = await mountSection();
	await page.get('[data-testid="agent-enabled"]').trigger('click');
	await flushPromises();
	expect(page.get('[data-testid="agent-error"]').text()).toContain(
		'/run/user/1000/wirevault/ssh-agent.sock'
	);
	// What the user sees and what the next click does agree: the switch
	// shows on with the error (its hidden input is checked after the click
	// anyway), off stops, on tries again.
	const toggle = page.get<HTMLInputElement>('[data-testid="agent-enabled"]');
	const shown = () =>
		toggle.element
			.closest('[data-part="root"]')
			?.getAttribute('data-state');
	expect(shown()).toBe('checked');
	expect(toggle.element.checked).toBe(true);
	await toggle.trigger('click');
	await flushPromises();
	expect(enabled).toEqual([true, false]);
	expect(page.find('[data-testid="agent-error"]').exists()).toBe(false);
	expect(shown()).toBe('unchecked');
	expect(toggle.element.checked).toBe(false);
	await toggle.trigger('click');
	await flushPromises();
	expect(enabled).toEqual([true, false, true]);
	page.unmount();
});

test('keys are offered one by one, per account and device; the note names what is never offered', async () => {
	const page = await mountSection();
	expect(page.text()).toContain('GitHub');
	expect(page.text()).toContain('SHA256:i2');
	expect(page.text()).toContain('Passphrase');
	expect(page.text()).toContain('DSA');
	await page.get('[data-testid="agent-offer-i2"]').trigger('click');
	await flushPromises();
	expect(stored().offered).toEqual(['i2/key']);
	await page.get('[data-testid="agent-offer-i2"]').trigger('click');
	await flushPromises();
	expect(stored().offered).toEqual([]);
	page.unmount();
});

test('a certificate the agent does not offer says why', async () => {
	useItemsStore().items = new Map(
		[
			key('i1', 'GitHub', 'ssh-ed25519-cert-v01@openssh.com AAAAold'),
			key('i2', 'Server'),
		].map((i) => [i.id, i])
	);
	crypto.sshCertificate.mockResolvedValue({
		status: 'expired',
		keyId: 'id',
		principals: [],
		validAfter: null,
		validBefore: 1609459200,
	});
	const page = await mountSection();
	const shown = page.findAll('[data-testid="ssh-certificate-status"]');
	expect(shown).toHaveLength(1);
	expect(shown[0].text()).toBe(
		de.sshCertificate.expired.replace(
			'{date}',
			new Date(1609459200 * 1000).toLocaleDateString()
		)
	);
	expect(crypto.sshCertificate).toHaveBeenCalledWith(
		'ssh-ed25519-cert-v01@openssh.com AAAAold',
		'ssh-ed25519 AAAA',
		expect.any(Number)
	);
	page.unmount();
});

test('hosts get names; saved approvals are listed and deleted', async () => {
	agent.settings.always = ['i1/key/SHA256:ab/cd+ef'];
	const page = await mountSection();
	await page
		.get(
			'[data-testid="host-fingerprint"] input, input[data-testid="host-fingerprint"]'
		)
		.setValue('SHA256:ab/cd+ef');
	await page
		.get('[data-testid="host-name"] input, input[data-testid="host-name"]')
		.setValue('git.example');
	await button(page, 'Zuordnen').trigger('click');
	await flushPromises();
	expect(stored().hosts).toEqual({ 'SHA256:ab/cd+ef': 'git.example' });
	const grant = page.get('[data-testid="agent-grant"]');
	expect(grant.text()).toContain('GitHub');
	expect(grant.text()).toContain('git.example');
	await button(page, 'Löschen').trigger('click');
	await flushPromises();
	expect(stored().always).toEqual([]);
	expect(page.find('[data-testid="agent-grant"]').exists()).toBe(false);
	await button(page, 'Entfernen').trigger('click');
	await flushPromises();
	expect(stored().hosts).toEqual({});
	page.unmount();
});
