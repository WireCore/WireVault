import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, type EffectScope } from 'vue';
import type { FieldJs } from '@wirevault/core-wasm';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { GUARD_MS } from '../agent/agentStore';
import {
	answer as answerShown,
	ipc,
	refs,
	setIpcEnabled,
	startIpc,
	type Decision,
	type IpcRequest,
} from './ipcStore';
import { disconnect, resetForTests, session } from '../session';
import { extension, setTrust } from './extension';

const exported = vi.hoisted(() => ({ bytes: new Uint8Array(0) }));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: {
		lockAll: vi.fn(async () => {}),
		exportKey: vi.fn(async () => exported.bytes),
		totpCode: vi.fn(async (input: string, unixSeconds: number) => {
			if (!input.startsWith('otpauth://'))
				throw new Error('TOTP_INVALID');
			return { code: `code-${unixSeconds}`, remaining: 30 };
		}),
	},
}));

const field = (
	id: string,
	type: string,
	value: unknown,
	label: string | null = null
): FieldJs => ({ id, type, role: null, label, value });

function item(
	id: string,
	fields: FieldJs[],
	deletedAt: string | null = null,
	vaultId = 'v1'
): DecryptedItem {
	return {
		id,
		vaultId,
		revision: 1,
		deletedAt,
		updatedAt: '2026-12-13T00:00:00Z',
		item: {
			type: 'login',
			templateVersion: 1,
			title: `Title ${id}`,
			sections: [{ id: 's', label: null, fields }],
		},
	};
}

const SECRETS = ['hunter2', 'PRIVATE', 'otpauth', 'passkey-key', '1234'];

function unlock() {
	const items = useItemsStore();
	items.items = new Map(
		[
			item('mail', [
				field('username', 'text', 'ann'),
				field('password', 'concealed', 'hunter2'),
				field('pin', 'concealed', '1234', 'PIN'),
				field('totp', 'totp', 'otpauth://totp/x?secret=AB'),
				field('flag', 'boolean', true),
				field('passkey', 'passkey', { privateKey: 'passkey-key' }),
			]),
			item('ssh', [
				field('key', 'sshKey', {
					privateKey: 'PRIVATE',
					publicKey: 'ssh-ed25519 AAAA',
					fingerprint: 'SHA256:x',
					keyType: 'ssh-ed25519',
					comment: '',
				}),
			]),
			item('gone', [field('password', 'concealed', 'old')], '2026-12-01'),
		].map((i) => [i.id, i])
	);
	items.vaults = [{ id: 'v1', name: 'Private', orgId: null } as never];
	useVaultStore().status = 'unlocked';
}

let calls: { cmd: string; args: Record<string, unknown> }[];
let scope: EffectScope;
const a = { server: 'https://a.example', userId: 'A' };
const b = { server: 'https://a.example', userId: 'B' };
const answers = () =>
	calls
		.filter((c) => c.cmd === 'ipc_answer')
		.map((c) => c.args as { requestId: number; answer: unknown });
const accounts = () =>
	calls.filter((c) => c.cmd === 'ipc_account').map((c) => c.args.account);
const CLI = { pid: 42, name: 'wirevault', path: '/usr/bin/wirevault' };
const OTHER = { pid: 43, name: 'python3', path: '/usr/bin/python3' };
let next = 0;
const list = (over: Partial<IpcRequest> = {}): IpcRequest => ({
	requestId: ++next,
	op: 'list',
	itemId: null,
	fieldId: null,
	process: CLI,
	...over,
});
const read = (
	itemId: string,
	fieldId: string,
	over: Partial<IpcRequest> = {}
): IpcRequest => list({ op: 'read', itemId, fieldId, ...over });

/// The dialog's answer to the request it shows, past the click guard.
async function answer(decision: Decision) {
	vi.setSystemTime(Date.now() + GUARD_MS);
	await answerShown(decision, ipc.request!.requestId);
}

async function shown(request: IpcRequest) {
	await emit('ipc://request', request);
	await vi.waitFor(() =>
		expect(ipc.request?.requestId).toBe(request.requestId)
	);
}

/// A request answered without a dialog: its answer.
async function direct(request: IpcRequest) {
	const before = answers().length;
	await emit('ipc://request', request);
	await vi.waitFor(() => expect(answers().length).toBe(before + 1));
	expect(ipc.request).toBeNull();
	return answers().at(-1)!;
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	setActivePinia(createPinia());
	resetForTests();
	localStorage.clear();
	calls = [];
	mockIPC(
		(cmd, args) => {
			calls.push({ cmd, args: args as Record<string, unknown> });
			if (cmd === 'ipc_enable')
				return {
					running: (args as { on: boolean }).on,
					address: '/run/user/1000/wirevault/desktop.sock',
					error: null,
				};
		},
		{ shouldMockEvents: true }
	);
	Object.assign(session, { state: 'connected', ...a });
	ipc.request = null;
	scope = effectScope();
	await scope.run(() => startIpc());
});
afterEach(() => {
	scope.stop();
	clearMocks();
	vi.useRealTimers();
});

test('Rust learns the account for hello: locked, unlocked once loaded, another account, none', async () => {
	await nextTick();
	expect(accounts().at(-1)).toEqual({ ...a, unlocked: false });
	useVaultStore().status = 'unlocked';
	await nextTick();
	expect(accounts().at(-1)).toEqual({ ...a, unlocked: false });
	unlock();
	await nextTick();
	expect(accounts().at(-1)).toEqual({ ...a, unlocked: true });
	Object.assign(session, b);
	await nextTick();
	expect(accounts().at(-1)).toEqual({ ...b, unlocked: true });
	Object.assign(session, { server: null, userId: null });
	await nextTick();
	expect(accounts().at(-1)).toBeNull();
});

test('list hands out refs of items not in the trash, with labels and types, never a value', async () => {
	unlock();
	expect(refs()).toEqual([
		{
			vaultId: 'v1',
			vaultName: 'Private',
			orgName: null,
			orgId: null,
			itemId: 'mail',
			title: 'Title mail',
			fields: [
				{ id: 'username', label: null, type: 'text' },
				{ id: 'password', label: null, type: 'concealed' },
				{ id: 'pin', label: 'PIN', type: 'concealed' },
				{ id: 'totp', label: null, type: 'totp' },
				{ id: 'flag', label: null, type: 'boolean' },
				{ id: 'passkey', label: null, type: 'passkey' },
			],
		},
		{
			vaultId: 'v1',
			vaultName: 'Private',
			orgName: null,
			orgId: null,
			itemId: 'ssh',
			title: 'Title ssh',
			fields: [{ id: 'key', label: null, type: 'sshKey' }],
		},
	]);
	await shown(list());
	expect(calls.some((c) => c.cmd === 'ipc_show')).toBe(true);
	await answer('once');
	const sent = answers()[0];
	expect(sent.answer).toEqual({ items: refs() });
	const text = JSON.stringify(sent);
	for (const secret of SECRETS) expect(text).not.toContain(secret);
	expect(text).not.toContain('value');
});

test("list names each item's vault, and an org vault's org with its id", async () => {
	unlock();
	const items = useItemsStore();
	items.vaults = [
		...items.vaults,
		{ id: 'v2', name: 'CI', orgId: 'o1' } as never,
		// An org this device knows nothing of: no name, never a guess.
		{ id: 'v3', name: 'Ops', orgId: 'o-gone' } as never,
	];
	items.items.set('ci', item('ci', [], null, 'v2'));
	items.items.set('ops', item('ops', [], null, 'v3'));
	items.items.set('lost', item('lost', [], null, 'v-unknown'));
	Object.defineProperty(useOrgsStore(), 'orgs', {
		value: [{ id: 'o1', name: 'Acme' }],
	});
	const names = Object.fromEntries(
		refs().map((r) => [r.itemId, [r.vaultName, r.orgName, r.orgId]])
	);
	expect(names).toEqual({
		mail: ['Private', null, null],
		ssh: ['Private', null, null],
		ci: ['CI', 'Acme', 'o1'],
		ops: ['Ops', null, 'o-gone'],
		lost: [null, null, null],
	});
});

test('read hands out the one field after the approval: text as it is, an sshKey as its public key, a totp as its current code, other values as JSON', async () => {
	unlock();
	for (const [itemId, fieldId, value, type] of [
		['mail', 'password', 'hunter2', 'concealed'],
		// The code for the second the answer goes out.
		['mail', 'totp', 'code-NOW', 'totp'],
		['mail', 'flag', 'true', 'boolean'],
		['ssh', 'key', 'ssh-ed25519 AAAA', 'sshKey'],
	]) {
		const request = read(itemId, fieldId);
		await shown(request);
		await answer('once');
		const now = String(Math.floor(Date.now() / 1000));
		expect(answers().at(-1)).toEqual({
			requestId: request.requestId,
			answer: { value: value.replace('NOW', now), type },
		});
	}
	expect(JSON.stringify(answers())).not.toContain('PRIVATE');
	expect(JSON.stringify(answers())).not.toContain('otpauth');
});

test('a totp field without a valid secret is unsupported, never its text', async () => {
	unlock();
	const items = useItemsStore();
	items.items.set('bad', item('bad', [field('totp', 'totp', 'not a seed')]));
	const request = read('bad', 'totp');
	await shown(request);
	await answer('once');
	expect(answers().at(-1)).toEqual({
		requestId: request.requestId,
		answer: { error: 'unsupported' },
	});
});

test('a missing item or field is not_found, a passkey unsupported, a locked vault locked; none shows a dialog', async () => {
	unlock();
	for (const [itemId, fieldId, error] of [
		['nope', 'password', 'not_found'],
		['mail', 'nope', 'not_found'],
		['gone', 'password', 'not_found'],
		['mail', 'passkey', 'unsupported'],
	]) {
		const request = read(itemId, fieldId);
		expect(await direct(request)).toEqual({
			requestId: request.requestId,
			answer: { error },
		});
	}
	useVaultStore().status = 'locked';
	await nextTick();
	for (const request of [list(), read('mail', 'password')])
		expect((await direct(request)).answer).toEqual({ error: 'locked' });
	expect(calls.some((c) => c.cmd === 'ipc_show')).toBe(false);
});

test('Ablehnen refuses; "Einmal" grants nothing', async () => {
	unlock();
	await shown(list());
	await answer('deny');
	expect(answers().at(-1)!.answer).toEqual({ error: 'denied' });
	await shown(list());
	await answer('once');
	await shown(list());
	expect(answers().length).toBe(2);
});

test('"bis zum Sperren" holds per program and op, for read per item, and ends with the lock', async () => {
	unlock();
	await shown(list());
	await answer('untilLock');
	expect(Object.keys((await direct(list())).answer as object)).toEqual([
		'items',
	]);
	// A listed program may not read yet; another program may not list.
	await shown(read('mail', 'password'));
	await answer('untilLock');
	expect(answers().at(-1)!.answer).toEqual({
		value: 'hunter2',
		type: 'concealed',
	});
	expect((await direct(read('mail', 'pin'))).answer).toEqual({
		value: '1234',
		type: 'concealed',
	});
	await shown(read('ssh', 'key'));
	await answer('deny');
	await shown(list({ process: OTHER }));
	await answer('deny');
	await shown(read('mail', 'password', { process: OTHER }));
	await answer('deny');
	// Not found and unsupported stay what they are.
	expect((await direct(read('mail', 'passkey'))).answer).toEqual({
		error: 'unsupported',
	});

	// Locked and unlocked again: asked again.
	useVaultStore().status = 'locked';
	await nextTick();
	unlock();
	await nextTick();
	await shown(list());
	await answer('deny');
	await shown(read('mail', 'password'));
	await answer('deny');
});

test('a read for the MCP server is asked every time: no grant answers it, none is given', async () => {
	unlock();
	const mcp = { purpose: 'mcp' };
	// A grant of the same program for the item does not cover it.
	await shown(read('mail', 'password'));
	await answer('untilLock');
	await shown(read('mail', 'password', mcp));
	await answer('once');
	expect(answers().at(-1)!.answer).toEqual({
		value: 'hunter2',
		type: 'concealed',
	});
	// "Bis zum Sperren" on it grants nothing either.
	await shown(read('mail', 'pin', mcp));
	await answer('untilLock');
	await shown(read('mail', 'pin', mcp));
	await answer('deny');
	expect(answers().at(-1)!.answer).toEqual({ error: 'denied' });
	// The plain grant still holds for the program's own reads.
	expect((await direct(read('mail', 'pin'))).answer).toEqual({
		value: '1234',
		type: 'concealed',
	});
});

test('"bis zum Sperren" ends with another account too, and needs a known program path', async () => {
	unlock();
	await shown(list());
	await answer('untilLock');
	Object.assign(session, b);
	await nextTick();
	await shown(list());
	await answer('deny');

	const unnamed = { pid: 7, name: null, path: null };
	await shown(list({ process: unnamed }));
	await answer('untilLock');
	expect(Object.keys(answers().at(-1)!.answer as object)).toEqual(['items']);
	await shown(list({ process: unnamed }));
	await answer('deny');
});

test('locking closes the open dialog; after 60 s it closes by itself', async () => {
	unlock();
	await shown(read('mail', 'password'));
	useVaultStore().status = 'locked';
	await vi.waitFor(() => expect(ipc.request).toBeNull());
	expect(JSON.stringify(answers())).not.toContain('hunter2');

	unlock();
	vi.useFakeTimers();
	await shown(list());
	vi.advanceTimersByTime(59_000);
	expect(ipc.request).not.toBeNull();
	vi.advanceTimersByTime(1_000);
	expect(ipc.request).toBeNull();
});

test('an answer meant for one request never approves the next; approvals count only after the guard', async () => {
	unlock();
	const first = list();
	await shown(first);
	const second = read('mail', 'password', { process: OTHER });
	await emit('ipc://request', second);
	// The dialog closes first: a click meant for the first finds nothing.
	expect(ipc.request).toBeNull();
	vi.setSystemTime(Date.now() + GUARD_MS);
	await answerShown('once', first.requestId);
	await vi.waitFor(() =>
		expect(ipc.request?.requestId).toBe(second.requestId)
	);
	// Shown again, with the guard.
	await answerShown('once', first.requestId);
	await answerShown('once', second.requestId);
	expect(answers()).toEqual([]);
	vi.setSystemTime(Date.now() + GUARD_MS);
	await answerShown('untilLock', first.requestId);
	expect(answers()).toEqual([]);
	// Ablehnen needs no wait.
	await shown(list());
	await answerShown('deny', ipc.request!.requestId);
	expect(answers().at(-1)!.answer).toEqual({ error: 'denied' });
});

test('the switch is per device: on starts the socket, off stops it, and a start takes the stored value', async () => {
	expect(calls.find((c) => c.cmd === 'ipc_enable')?.args).toEqual({
		on: false,
	});
	await setIpcEnabled(true);
	expect(ipc.status).toMatchObject({ running: true });
	expect(calls.at(-1)).toEqual({ cmd: 'ipc_enable', args: { on: true } });

	scope.stop();
	calls = [];
	scope = effectScope();
	await scope.run(() => startIpc());
	expect(calls.find((c) => c.cmd === 'ipc_enable')?.args).toEqual({
		on: true,
	});
	await setIpcEnabled(false);
	expect(ipc.status).toMatchObject({ running: false });
});

// ---- The browser extension's ops.

const PUBLIC = 'ZXh0ZW5zaW9uLWtleQ';
const pair = (over: Partial<IpcRequest> = {}): IpcRequest =>
	list({
		op: 'extension.pair',
		publicKey: PUBLIC,
		label: 'Firefox',
		code: '042137',
		...over,
	});
const unlockRequest = (over: Partial<IpcRequest> = {}): IpcRequest =>
	list({ op: 'extension.unlock', publicKey: PUBLIC, ...over });

function openKey() {
	unlock();
	exported.bytes = new Uint8Array(32).fill(0xfb);
	vi.spyOn(useVaultStore(), 'unlockedKeys').mockReturnValue({
		handle: 3,
		publicKey: new Uint8Array(32),
		keyId: 1,
		dataKeyWrap: null,
	});
}

test('pairing shows the code and adds the extension only when confirmed', async () => {
	unlock();
	await shown(pair());
	expect(ipc.request?.code).toBe('042137');
	await answer('deny');
	expect(answers().at(-1)!.answer).toEqual({ error: 'denied' });
	expect(extension.settings.pairings).toEqual([]);
	await shown(pair());
	await answer('once');
	expect(answers().at(-1)!.answer).toEqual({ paired: true });
	expect(extension.settings.pairings).toMatchObject([
		{ publicKey: PUBLIC, label: 'Firefox' },
	]);
	// Per account, in this device's storage.
	expect(
		JSON.parse(localStorage.getItem(`wirevault:extension:${a.server}|A`)!)
	).toMatchObject({ pairings: [{ publicKey: PUBLIC }] });
	// Paired again: one entry.
	await shown(pair({ label: 'Firefox 2' }));
	await answer('once');
	expect(extension.settings.pairings).toMatchObject([{ label: 'Firefox 2' }]);
});

test('unlock asks every time by default and hands the account key to Rust, wiped here', async () => {
	openKey();
	extension.settings.pairings = [
		{ id: 'p1', publicKey: PUBLIC, label: 'Firefox', pairedAt: '' },
	];
	const bytes = exported.bytes;
	await shown(unlockRequest());
	// No "Bis zum Sperren" for the extension.
	await answer('untilLock');
	expect(answers().at(-1)!.answer).toEqual({
		accountKey: Buffer.from(new Uint8Array(32).fill(0xfb)).toString(
			'base64url'
		),
	});
	expect(bytes.every((b) => b === 0)).toBe(true);
	await shown(unlockRequest());
	await answer('deny');
	expect(answers().at(-1)!.answer).toEqual({ error: 'denied' });
});

test('"Gekoppelter Extension vertrauen" unlocks a paired extension without a dialog, only while unlocked', async () => {
	openKey();
	extension.settings.pairings = [
		{ id: 'p1', publicKey: PUBLIC, label: 'Firefox', pairedAt: '' },
	];
	setTrust(true);
	expect(
		Object.keys((await direct(unlockRequest())).answer as object)
	).toEqual(['accountKey']);
	// Not paired, or another key: not_found, no dialog either way.
	expect(
		(await direct(unlockRequest({ publicKey: 'other' }))).answer
	).toEqual({ error: 'not_found' });
	setTrust(false);
	expect(
		(await direct(unlockRequest({ publicKey: 'other' }))).answer
	).toEqual({ error: 'not_found' });
	setTrust(true);
	useVaultStore().status = 'locked';
	await nextTick();
	expect((await direct(unlockRequest())).answer).toEqual({ error: 'locked' });
});

test('pairings and the mode are per account and go with its disconnect', async () => {
	unlock();
	await shown(pair());
	await answer('once');
	setTrust(true);
	Object.assign(session, b);
	await nextTick();
	expect(extension.settings).toEqual({ trust: false, pairings: [] });
	Object.assign(session, a);
	await nextTick();
	expect(extension.settings.trust).toBe(true);
	expect(extension.settings.pairings).toHaveLength(1);
});

test('disconnecting deletes the pairings, the mode and the pairing key in the keyring', async () => {
	unlock();
	await shown(pair());
	await answer('once');
	const stored = `wirevault:extension:${a.server}|${a.userId}`;
	expect(localStorage.getItem(stored)).toContain(PUBLIC);
	localStorage.setItem(
		'wirevault:connection',
		JSON.stringify({ ...a, sessionId: 's1' })
	);
	await disconnect();
	expect(localStorage.getItem(stored)).toBeNull();
	expect(calls.find((c) => c.cmd === 'extension_forget')?.args).toEqual(a);
	expect(session.leftovers).toEqual([]);
});

test('the extension switch is per device and runs the socket for its ops only', async () => {
	expect(calls.find((c) => c.cmd === 'ipc_extension')?.args).toEqual({
		on: false,
	});
	const { setExtensionEnabled } = await import('./extension');
	await setExtensionEnabled(true);
	expect(extension.enabled).toBe(true);
	expect(ipc.enabled).toBe(false);
	expect(localStorage.getItem('wirevault:extension:enabled')).toBe('1');
	scope.stop();
	calls = [];
	scope = effectScope();
	await scope.run(() => startIpc());
	expect(calls.find((c) => c.cmd === 'ipc_extension')?.args).toEqual({
		on: true,
	});
	expect(calls.find((c) => c.cmd === 'ipc_enable')?.args).toEqual({
		on: false,
	});
});
