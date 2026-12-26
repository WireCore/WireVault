import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, type EffectScope } from 'vue';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import {
	agent,
	answer as answerShown,
	forgetGrant,
	GUARD_MS,
	nameHost,
	setAgentEnabled,
	setOffered,
	sshKeys,
	startAgent,
	type AgentRequest,
	type Decision,
} from './agentStore';
import { disconnect, resetForTests, session } from '../session';

vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn(async () => {}) },
}));

const PLAIN =
	'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n-----END OPENSSH PRIVATE KEY-----\n';
const ENCRYPTED =
	'-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAACmFlczI1Ni1jdHIAAAAGYmNyeXB0AAAAGAAAABD\n-----END OPENSSH PRIVATE KEY-----\n';

function item(
	id: string,
	keyType: string,
	privateKey: string | null,
	deletedAt: string | null = null,
	certificate?: string
): DecryptedItem {
	return {
		id,
		vaultId: 'v1',
		revision: 1,
		deletedAt,
		updatedAt: '2026-12-13T00:00:00Z',
		item: {
			type: 'sshKey',
			templateVersion: 1,
			title: `Title ${id}`,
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
								privateKey,
								publicKey: `${keyType} AAAA${id}`,
								fingerprint: `SHA256:${id}`,
								keyType,
								comment: '',
								...(certificate === undefined
									? {}
									: { certificate }),
							},
						},
						{
							id: 'note',
							type: 'text',
							role: null,
							label: null,
							value: 'x',
						},
					],
				},
			],
		},
	};
}

let calls: { cmd: string; args: Record<string, unknown> }[];
let scope: EffectScope;
const a = { server: 'https://a.example', userId: 'A' };
const b = { server: 'https://a.example', userId: 'B' };
const offered = () =>
	calls
		.filter((c) => c.cmd === 'agent_offer')
		.map((c) => c.args.keys as { itemId: string }[] | null)
		.map((keys) => keys && keys.map((k) => k.itemId));
const answers = () =>
	calls.filter((c) => c.cmd === 'agent_answer').map((c) => c.args);
const request = (over: Partial<AgentRequest> = {}): AgentRequest => ({
	requestId: 1,
	itemId: 'ed',
	fieldId: 'key',
	process: { pid: 42, name: 'ssh', path: '/usr/bin/ssh' },
	host: 'SHA256:host',
	...over,
});

/// The dialog's answer to the request it shows, past the click guard.
async function answer(decision: Decision) {
	vi.setSystemTime(Date.now() + GUARD_MS);
	await answerShown(decision, agent.request!.requestId);
}

function unlock() {
	const items = useItemsStore();
	items.items = new Map(
		[
			item('ed', 'ssh-ed25519', PLAIN),
			item(
				'rsa',
				'ssh-rsa',
				PLAIN,
				null,
				' ssh-rsa-cert-v01@openssh.com AAAArsa\n'
			),
			item('blank', 'ssh-ed25519', PLAIN, null, ' \n'),
			item('enc', 'ssh-ed25519', ENCRYPTED),
			item('dsa', 'ssh-dss', PLAIN),
			item('sk', 'sk-ssh-ed25519@openssh.com', PLAIN),
			item('pub', 'ssh-ed25519', null),
			item('gone', 'ssh-ed25519', PLAIN, '2026-12-12T00:00:00Z'),
		].map((i) => [i.id, i])
	);
	items.vaults = [{ id: 'v1' } as never];
	useVaultStore().status = 'unlocked';
}

beforeEach(async () => {
	// The click guard reads the clock; timers stay real.
	vi.useFakeTimers({ toFake: ['Date'] });
	setActivePinia(createPinia());
	resetForTests();
	localStorage.clear();
	calls = [];
	mockIPC(
		(cmd, args) => {
			calls.push({ cmd, args: args as Record<string, unknown> });
			if (cmd === 'agent_enable')
				return {
					running: (args as { on: boolean }).on,
					address: '/run/user/1000/wirevault/ssh-agent.sock',
					error: null,
				};
		},
		{ shouldMockEvents: true }
	);
	Object.assign(session, { state: 'connected', ...a });
	scope = effectScope();
	await scope.run(() => startAgent());
});
afterEach(() => {
	scope.stop();
	clearMocks();
	vi.useRealTimers();
});

test('only unencrypted OpenSSH keys of items not in the trash can be offered; no DSA, no security keys', () => {
	unlock();
	expect(sshKeys().map((k) => k.itemId)).toEqual(['ed', 'rsa', 'blank']);
	expect(sshKeys()[0]).toMatchObject({
		itemId: 'ed',
		fieldId: 'key',
		title: 'Title ed',
		fingerprint: 'SHA256:ed',
		publicKey: 'ssh-ed25519 AAAAed',
	});
});

test('Rust gets the offered keys while unlocked and loaded, and null while locked', async () => {
	await nextTick();
	expect(offered().at(-1)).toBeNull();
	useVaultStore().status = 'unlocked';
	await nextTick();
	// Unlocked, but the vault is still loading: as locked.
	expect(offered().at(-1)).toBeNull();
	unlock();
	await nextTick();
	expect(offered().at(-1)).toEqual([]);
	setOffered('ed', 'key', true);
	await nextTick();
	expect(offered().at(-1)).toEqual(['ed']);
	expect(calls.findLast((c) => c.cmd === 'agent_offer')!.args.keys).toEqual([
		{
			itemId: 'ed',
			fieldId: 'key',
			title: 'Title ed',
			publicKey: 'ssh-ed25519 AAAAed',
			certificate: null,
		},
	]);
	setOffered('rsa', 'key', true);
	setOffered('blank', 'key', true);
	setOffered('ed', 'key', false);
	await nextTick();
	expect(offered().at(-1)).toEqual(['rsa', 'blank']);
	// Rust judges the certificate; a blank one is none.
	expect(
		(
			calls.findLast((c) => c.cmd === 'agent_offer')!.args.keys as {
				certificate: string | null;
			}[]
		).map((k) => k.certificate)
	).toEqual(['ssh-rsa-cert-v01@openssh.com AAAArsa', null]);
	useVaultStore().status = 'locked';
	await nextTick();
	expect(offered().at(-1)).toBeNull();
});

test('a request opens the dialog and the window; the answer carries the private key, deny none', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request());
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(1));
	expect(calls.some((c) => c.cmd === 'agent_show')).toBe(true);
	await answer('once');
	expect(agent.request).toBeNull();
	expect(answers()).toEqual([
		{ requestId: 1, decision: 'once', privateKey: PLAIN },
	]);
	// "Einmal" grants nothing: the next one asks again.
	await emit('agent://request', request({ requestId: 2 }));
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(2));
	await answer('deny');
	expect(answers()[1]).toEqual({
		requestId: 2,
		decision: 'deny',
		privateKey: null,
	});
});

test('"bis zum Sperren" answers this key at once until the lock, whichever host', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request());
	await vi.waitFor(() => expect(agent.request).not.toBeNull());
	await answer('untilLock');
	await emit('agent://request', request({ requestId: 2, host: null }));
	await vi.waitFor(() => expect(answers().length).toBe(2));
	expect(answers()[1]).toMatchObject({ requestId: 2, privateKey: PLAIN });
	expect(agent.request).toBeNull();

	// Locked and unlocked again: asked again.
	useVaultStore().status = 'locked';
	await nextTick();
	unlock();
	await nextTick();
	await emit('agent://request', request({ requestId: 3 }));
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(3));
	expect(answers().length).toBe(2);
});

test('"bis zum Sperren" never answers a request through a forwarded agent: its dialog shows', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request());
	await vi.waitFor(() => expect(agent.request).not.toBeNull());
	await answer('untilLock');
	await emit('agent://request', request({ requestId: 2, forwarded: true }));
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(2));
	expect(agent.request?.forwarded).toBe(true);
	expect(answers().length).toBe(1);
	// The grant still holds for this machine's own requests.
	await answer('deny');
	await emit('agent://request', request({ requestId: 3 }));
	await vi.waitFor(() => expect(answers().length).toBe(3));
	expect(answers()[2]).toMatchObject({ requestId: 3, privateKey: PLAIN });
});

test('"immer für diesen Host" holds for exactly that key and host fingerprint, and only for this account', async () => {
	unlock();
	setOffered('ed', 'key', true);
	setOffered('rsa', 'key', true);
	await emit('agent://request', request());
	await vi.waitFor(() => expect(agent.request).not.toBeNull());
	await answer('always');
	expect(agent.settings.always).toEqual(['ed/key/SHA256:host']);

	await emit('agent://request', request({ requestId: 2 }));
	await vi.waitFor(() => expect(answers().length).toBe(2));
	expect(answers()[1]).toMatchObject({ requestId: 2, privateKey: PLAIN });
	// Another host, another key, or no host: the dialog.
	for (const [id, over] of [
		[3, { host: 'SHA256:other' }],
		[4, { itemId: 'rsa' }],
		[5, { host: null }],
	] as const) {
		await emit('agent://request', request({ requestId: id, ...over }));
		await vi.waitFor(() => expect(agent.request?.requestId).toBe(id));
		await answer('deny');
	}
	expect(answers().length).toBe(5);

	// Another account of the same server sees none of it.
	Object.assign(session, b);
	await nextTick();
	expect(agent.settings).toEqual({ offered: [], always: [], hosts: {} });
	await emit('agent://request', request({ requestId: 6 }));
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(6));

	// Back to A: still there.
	Object.assign(session, a);
	await nextTick();
	expect(agent.settings.always).toEqual(['ed/key/SHA256:host']);
	forgetGrant('ed/key/SHA256:host');
	expect(agent.settings.always).toEqual([]);
});

test('without a host there is no "immer"', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request({ host: null }));
	await vi.waitFor(() => expect(agent.request).not.toBeNull());
	await answer('always');
	expect(agent.settings.always).toEqual([]);
	expect(answers()[0]).toMatchObject({ decision: 'deny', privateKey: null });
});

test('locking refuses the open dialog; after 60 s the dialog closes by itself', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request());
	await vi.waitFor(() => expect(agent.request).not.toBeNull());
	useVaultStore().status = 'locked';
	await vi.waitFor(() => expect(agent.request).toBeNull());
	expect(answers()).toEqual([
		{ requestId: 1, decision: 'deny', privateKey: null },
	]);

	unlock();
	vi.useFakeTimers();
	await emit('agent://request', request({ requestId: 2 }));
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(2));
	vi.advanceTimersByTime(59_000);
	expect(agent.request?.requestId).toBe(2);
	vi.advanceTimersByTime(1_000);
	expect(agent.request).toBeNull();
});

test('an answer meant for request 1 never approves request 2, also when 1 timed out in Rust while shown', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request());
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(1));
	// Rust gave up on 1 and asks for 2 (another process, another key).
	await emit(
		'agent://request',
		request({
			requestId: 2,
			itemId: 'rsa',
			process: { pid: 7, name: 'evil', path: '/tmp/evil' },
		})
	);
	// The dialog closes first: a click meant for 1 finds nothing.
	expect(agent.request).toBeNull();
	vi.setSystemTime(Date.now() + GUARD_MS);
	await answerShown('once', 1);
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(2));
	// Shown again, with the guard: the click that was on its way does nothing.
	await answerShown('once', 1);
	await answerShown('once', 2);
	expect(answers()).toEqual([]);
	expect(agent.request?.requestId).toBe(2);
	// Ablehnen needs no wait.
	await answerShown('deny', 2);
	expect(answers()).toEqual([
		{ requestId: 2, decision: 'deny', privateKey: null },
	]);
});

test('approvals count only after the guard; an old id is ignored', async () => {
	unlock();
	setOffered('ed', 'key', true);
	await emit('agent://request', request({ requestId: 5 }));
	await vi.waitFor(() => expect(agent.request?.requestId).toBe(5));
	// Right away (vi.waitFor moves the fake clock a little): nothing.
	await answerShown('once', 5);
	expect(answers()).toEqual([]);
	vi.setSystemTime(Date.now() + GUARD_MS);
	await answerShown('once', 4);
	expect(answers()).toEqual([]);
	await answerShown('once', 5);
	expect(answers()).toEqual([
		{ requestId: 5, decision: 'once', privateKey: PLAIN },
	]);
});

test('host names are local per account; disconnecting deletes offers, grants and names', async () => {
	unlock();
	setOffered('ed', 'key', true);
	nameHost('SHA256:host', 'git.example');
	expect(agent.settings.hosts).toEqual({ 'SHA256:host': 'git.example' });
	nameHost('SHA256:host', '');
	expect(agent.settings.hosts).toEqual({});
	nameHost('SHA256:host', 'git.example');
	const stored = `wirevault:agent:${a.server}|${a.userId}`;
	expect(localStorage.getItem(stored)).toContain('git.example');
	localStorage.setItem(
		'wirevault:connection',
		JSON.stringify({ ...a, sessionId: 's1' })
	);
	await disconnect();
	expect(localStorage.getItem(stored)).toBeNull();
});

test('the switch is per device: on starts the listener, off stops it, and a start takes the stored value', async () => {
	expect(calls.find((c) => c.cmd === 'agent_enable')?.args).toEqual({
		on: false,
	});
	await setAgentEnabled(true);
	expect(agent.status).toMatchObject({ running: true });
	expect(calls.at(-1)).toEqual({ cmd: 'agent_enable', args: { on: true } });

	scope.stop();
	calls = [];
	scope = effectScope();
	await scope.run(() => startAgent());
	expect(calls.find((c) => c.cmd === 'agent_enable')?.args).toEqual({
		on: true,
	});
	await setAgentEnabled(false);
	expect(agent.status).toMatchObject({ running: false });
});
