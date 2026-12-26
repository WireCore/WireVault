import { reactive, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { onDisconnect, session, type Account } from '../session';

/// The SSH agent's side in the WebView; Rust lists and signs
/// (`src-tauri/src/agent`). Rust gets only public keys, and a private key
/// only with the answer to one signature.
///
/// Per account and device, in localStorage, never in the vault: which keys
/// are offered, the grants "Immer für diesen Host" and the names of hosts.
/// Grants "Bis zum Sperren" live in memory until the vault locks. Whether
/// the agent runs is per device.

/// `Peer` in listen/mod.rs.
export type Process = {
	pid: number | null;
	name: string | null;
	path: string | null;
};

/// `agent://request`: a signature waits. `host` is the fingerprint of the
/// host key for a login to that host, else null. `forwarded`: it comes
/// through a forwarded agent (`ssh -A`), from another machine.
export type AgentRequest = {
	requestId: number;
	itemId: string;
	fieldId: string;
	process: Process;
	host: string | null;
	forwarded?: boolean;
};

export type Decision = 'once' | 'untilLock' | 'always' | 'deny';

/// `Status` in agent/mod.rs.
export type AgentStatus = {
	running: boolean;
	address: string | null;
	error: 'in_use' | 'foreign' | 'failed' | null;
};

/// An sshKey field the agent can offer. Rust lists its certificate too
/// while it is valid.
export type SshKey = {
	itemId: string;
	fieldId: string;
	title: string;
	fingerprint: string;
	publicKey: string;
	certificate?: string;
};

type Settings = {
	// `<itemId>/<fieldId>`
	offered: string[];
	// `<itemId>/<fieldId>/<host fingerprint>`
	always: string[];
	hosts: Record<string, string>;
};

type SshValue = {
	privateKey: string | null;
	publicKey: string;
	fingerprint: string;
	keyType: string;
	certificate?: string;
};

const ENABLED = 'wirevault:agent:enabled';
const key = (account: Account) =>
	`wirevault:agent:${account.server}|${account.userId}`;
const ref = (itemId: string, fieldId: string) => `${itemId}/${fieldId}`;
const empty = (): Settings => ({ offered: [], always: [], hosts: {} });
// How long Rust waits for an answer (approvals.rs).
const WAIT_MS = 60_000;
/// Approvals right after a request shows count for nothing: a click or key
/// meant for the request before must not land on this one.
export const GUARD_MS = 500;

export const agent = reactive({
	status: null as AgentStatus | null,
	// The request the dialog shows.
	request: null as AgentRequest | null,
	// The connected account's.
	settings: empty(),
});

const untilLock = new Set<string>();
let closing: ReturnType<typeof setTimeout> | undefined;
let shownAt = 0;
// The last request from Rust; one waiting for its tick may be outdated.
let latest: AgentRequest | null = null;

const account = (): Account | null =>
	session.server && session.userId
		? { server: session.server, userId: session.userId }
		: null;

function load(current: Account | null): Settings {
	try {
		const stored = current && localStorage.getItem(key(current));
		return stored
			? { ...empty(), ...(JSON.parse(stored) as Partial<Settings>) }
			: empty();
	} catch {
		return empty();
	}
}

function save() {
	const current = account();
	if (current)
		localStorage.setItem(key(current), JSON.stringify(agent.settings));
}

// Unencrypted OpenSSH, as the vault keeps imported keys: the start of the
// base64 of `openssh-key-v1` with the cipher `none`. A key with a
// passphrase is not offered.
const PLAIN =
	/^-----BEGIN OPENSSH PRIVATE KEY-----\s+b3BlbnNzaC1rZXktdjEAAAAABG5vbmU/;
// OpenSSH turns DSA off; a security key cannot sign in software.
const NOT_OFFERED = /^(ssh-dss|sk-)/;

/// The vault's sshKey fields with a private key the agent can sign with.
export function sshKeys(): SshKey[] {
	const keys: SshKey[] = [];
	for (const { id, item, deletedAt } of useItemsStore().items.values()) {
		if (deletedAt) continue;
		for (const section of item.sections)
			for (const field of section.fields) {
				const value = field.value as SshValue | undefined;
				if (
					field.type === 'sshKey' &&
					PLAIN.test(value?.privateKey ?? '') &&
					!NOT_OFFERED.test(value!.keyType)
				)
					keys.push({
						itemId: id,
						fieldId: field.id,
						title: item.title,
						fingerprint: value!.fingerprint,
						publicKey: value!.publicKey,
						certificate: value!.certificate?.trim() || undefined,
					});
			}
	}
	return keys;
}

const privateKey = (itemId: string, fieldId: string) =>
	(
		useItemsStore()
			.items.get(itemId)
			?.item.sections.flatMap((s) => s.fields)
			.find((f) => f.id === fieldId)?.value as SshValue | undefined
	)?.privateKey ?? null;

// What Rust lists: null while locked, and while the vault is still loading
// after the unlock (a waiting signature waits on).
function offers() {
	if (useVaultStore().status !== 'unlocked' || !useItemsStore().vaults.length)
		return null;
	return sshKeys()
		.filter((k) =>
			agent.settings.offered.includes(ref(k.itemId, k.fieldId))
		)
		.map(({ itemId, fieldId, title, publicKey, certificate }) => ({
			itemId,
			fieldId,
			title,
			publicKey,
			certificate: certificate ?? null,
		}));
}

export function setOffered(itemId: string, fieldId: string, on: boolean) {
	const entry = ref(itemId, fieldId);
	const offered = agent.settings.offered.filter((o) => o !== entry);
	agent.settings.offered = on ? [...offered, entry] : offered;
	save();
}

/// An empty name removes it.
export function nameHost(fingerprint: string, name: string) {
	const hosts = Object.entries(agent.settings.hosts).filter(
		([known]) => known !== fingerprint
	);
	if (name.trim()) hosts.push([fingerprint, name.trim()]);
	agent.settings.hosts = Object.fromEntries(hosts);
	save();
}

/// `<name> (<fingerprint>)` for a host with a name, else the fingerprint.
export function hostLabel(fingerprint: string) {
	const name = new Map(Object.entries(agent.settings.hosts)).get(fingerprint);
	return name ? `${name} (${fingerprint})` : fingerprint;
}

export function forgetGrant(entry: string) {
	agent.settings.always = agent.settings.always.filter((a) => a !== entry);
	save();
}

async function send(request: AgentRequest, decision: Decision) {
	const key =
		decision === 'deny'
			? null
			: privateKey(request.itemId, request.fieldId);
	await invoke('agent_answer', {
		requestId: request.requestId,
		decision: key ? decision : 'deny',
		privateKey: key,
	}).catch(() => {});
}

/// The dialog's answer to the request it showed (`requestId`): another
/// request, or an approval within [`GUARD_MS`] of showing, does nothing.
/// "Immer" needs a host; without one it refuses.
export async function answer(decision: Decision, requestId: number) {
	const request = agent.request;
	if (request?.requestId !== requestId) return;
	if (decision !== 'deny' && Date.now() - shownAt < GUARD_MS) return;
	agent.request = null;
	clearTimeout(closing);
	const entry = ref(request.itemId, request.fieldId);
	if (decision === 'always' && !request.host) decision = 'deny';
	if (decision === 'untilLock') untilLock.add(entry);
	if (decision === 'always') {
		agent.settings.always = [
			...agent.settings.always,
			`${entry}/${request.host}`,
		];
		save();
	}
	await send(request, decision);
}

function show(request: AgentRequest) {
	if (latest !== request) return;
	agent.request = request;
	shownAt = Date.now();
	clearTimeout(closing);
	// Rust gives up after its 60 s; the dialog goes with it.
	closing = setTimeout(() => {
		if (agent.request?.requestId === request.requestId)
			agent.request = null;
	}, WAIT_MS);
	void invoke('agent_show').catch(() => {});
}

function granted(request: AgentRequest): Decision | null {
	const entry = ref(request.itemId, request.fieldId);
	// A forwarded agent (another machine) always shows its dialog: "Bis zum
	// Sperren" was given for this machine's programs.
	if (untilLock.has(entry) && !request.forwarded) return 'untilLock';
	if (
		request.host &&
		agent.settings.always.includes(`${entry}/${request.host}`)
	)
		return 'always';
	return null;
}

/// Starts or stops the listener; the choice is kept for the next start.
export async function setAgentEnabled(on: boolean) {
	if (on) localStorage.setItem(ENABLED, '1');
	else localStorage.removeItem(ENABLED);
	agent.status = await invoke<AgentStatus>('agent_enable', { on }).catch(
		() => ({ running: false, address: null, error: 'failed' as const })
	);
}

/// At start: the stored switch, the account's settings, the offers on every
/// change, the requests from Rust.
export async function startAgent() {
	const vault = useVaultStore();
	onDisconnect('SSH-Agent', (gone) => {
		localStorage.removeItem(key(gone));
		untilLock.clear();
	});
	watch(
		() => [session.server, session.userId],
		() => {
			agent.settings = load(account());
			untilLock.clear();
		},
		{ immediate: true }
	);
	watch(
		() => vault.status,
		(status) => {
			if (status === 'unlocked') return;
			untilLock.clear();
			if (agent.request) void answer('deny', agent.request.requestId);
		}
	);
	watch(
		() => JSON.stringify(offers()),
		(keys) =>
			void invoke('agent_offer', { keys: JSON.parse(keys) }).catch(
				() => {}
			),
		{ immediate: true }
	);
	void listen<AgentRequest>('agent://request', ({ payload }) => {
		// A new request means Rust gave up on the shown one: the dialog
		// closes first and opens on the next tick with the new one.
		latest = payload;
		const replaced = agent.request !== null;
		agent.request = null;
		const decision = granted(payload);
		if (decision) return void send(payload, decision);
		if (!replaced) return show(payload);
		setTimeout(() => show(payload), 0);
	});
	await setAgentEnabled(localStorage.getItem(ENABLED) === '1');
}
