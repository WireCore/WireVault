import { reactive, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { FieldJs } from '@wirevault/core-wasm';
import { useDataStore } from '@wirevault/client/stores/data';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import { GUARD_MS, type AgentStatus, type Process } from '../agent/agentStore';
import { session } from '../session';
import {
	accountKey,
	addPairing,
	extension,
	pairingOf,
	startExtension,
} from './extension';

/// The local socket's side in the WebView (desktop integration for the CLI
/// and WireTerm); Rust serves the socket (`src-tauri/src/ipc`) and holds no
/// vault data. It asks here for the refs of `list` and the one value of
/// `read`, which go out only after the user's approval.
///
/// Approvals are per program (the path of its executable) and op:
/// "Einmal", "Bis zum Sperren" (in memory until the vault locks or the
/// account changes; for `read` only for fields of the same item) and
/// "Ablehnen". A program without a known path gets no "Bis zum Sperren",
/// nor a `read` with a `purpose` (`mcp`: the CLI's MCP server asks for an
/// AI assistant): it is asked every time, and no earlier grant answers it.
///
/// `read` hands out every field type but `passkey` (`unsupported`), of an
/// `sshKey` only the public key and of a `totp` only its current code; with
/// the field's type, and Rust lets only known types go out. Whether the
/// socket runs is per device.
///
/// The browser extension's `extension.pair` (the dialog shows the code the
/// extension shows too) and `extension.unlock` (the account key for a
/// paired extension, `not_found` for any other; without a dialog when the
/// account trusts its paired extensions) come the same way, one dialog after
/// the other with the rest (`extension.ts`).

/// `ipc://request`: `itemId`, `fieldId` and `purpose` only for `read`;
/// `publicKey` for the extension's ops, `label` and `code` for pairing.
export type IpcRequest = {
	requestId: number;
	op: 'list' | 'read' | 'extension.pair' | 'extension.unlock';
	itemId: string | null;
	fieldId: string | null;
	process: Process;
	purpose?: string;
	publicKey?: string;
	label?: string;
	code?: string;
};

export type Decision = 'once' | 'untilLock' | 'deny';

type Answer =
	| { error: 'locked' | 'denied' | 'not_found' | 'unsupported' }
	| { items: Ref[] }
	| { value: string; type: string }
	| { paired: true }
	| { accountKey: string };

/// `Ref` in crates/desktop-ipc: never a value. `orgName` and `orgId` are
/// null for a private vault.
export type Ref = {
	vaultId: string;
	vaultName: string | null;
	orgName: string | null;
	orgId: string | null;
	itemId: string;
	title: string;
	fields: { id: string; label: string | null; type: string }[];
};

const ENABLED = 'wirevault:ipc:enabled';
// How long Rust waits for an answer (ipc/approvals.rs).
const WAIT_MS = 60_000;

export const ipc = reactive({
	// `list` and `read` switched on (the socket may run for the extension).
	enabled: false,
	status: null as AgentStatus | null,
	// The request the dialog shows.
	request: null as IpcRequest | null,
});

const untilLock = new Set<string>();
let closing: ReturnType<typeof setTimeout> | undefined;
let shownAt = 0;
// The last request from Rust; one waiting for its tick may be outdated.
let latest: IpcRequest | null = null;

/// What "Bis zum Sperren" covers: the program and op, for `read` the item.
/// Never the extension's ops, nor a request with a `purpose`.
export const grantOf = (request: IpcRequest) =>
	request.process.path &&
	!request.purpose &&
	!request.op.startsWith('extension.')
		? [request.process.path, request.op, request.itemId ?? ''].join('\n')
		: null;

const unlocked = () =>
	useVaultStore().status === 'unlocked' && !!useItemsStore().vaults.length;

/// The field `fieldId` of the item `itemId` (not in the trash).
export function fieldOf(itemId: string | null, fieldId: string | null) {
	const entry = itemId ? useItemsStore().items.get(itemId) : undefined;
	if (!entry || entry.deletedAt) return null;
	const field = entry.item.sections
		.flatMap((s) => s.fields)
		.find((f) => f.id === fieldId);
	return field ? { entry, field } : null;
}

/// What `list` hands out: titles, field ids, labels and types of the
/// connected account's items, with their vault's and org's names, never a
/// value.
export function refs(): Ref[] {
	const data = useDataStore();
	const items = useItemsStore();
	const orgs = useOrgsStore().orgs;
	return [...items.items.values()]
		.filter((entry) => !entry.deletedAt)
		.map(({ id, vaultId, item }) => {
			const template = data
				.templateFor(item.type, vaultId)
				?.sections.flatMap((s) => s.fields);
			const vault = items.vaults.find((v) => v.id === vaultId);
			const org = orgs.find((o) => o.id === vault?.orgId);
			return {
				vaultId,
				vaultName: vault?.name ?? null,
				orgName: org?.name ?? null,
				orgId: vault?.orgId ?? null,
				itemId: id,
				title: item.title,
				fields: item.sections
					.flatMap((s) => s.fields)
					.map((f) => ({
						id: f.id,
						label:
							template?.find((t) => t.id === f.id)?.label ??
							f.label ??
							null,
						type: f.type,
					})),
			};
		});
}

/// A field's value as `read` hands it out: text as it is, an `sshKey` as
/// its public key, other values (an address, a boolean) as JSON. A `totp`
/// goes through `result`: its code, never the seed.
export function valueOf(field: FieldJs): string {
	if (field.type === 'sshKey')
		return (field.value as { publicKey?: string } | null)?.publicKey ?? '';
	if (field.value === undefined || field.value === null) return '';
	return typeof field.value === 'string'
		? field.value
		: JSON.stringify(field.value);
}

// Answered without a dialog: locked, no such field, a passkey, an
// extension that is not paired.
function refusal(request: IpcRequest): Answer | null {
	if (!unlocked()) return { error: 'locked' };
	if (request.op === 'extension.unlock')
		return pairingOf(request.publicKey) ? null : { error: 'not_found' };
	if (request.op === 'list' || request.op === 'extension.pair') return null;
	const found = fieldOf(request.itemId, request.fieldId);
	if (!found) return { error: 'not_found' };
	if (found.field.type === 'passkey') return { error: 'unsupported' };
	return null;
}

async function result(request: IpcRequest): Promise<Answer> {
	const refused = refusal(request);
	if (refused) return refused;
	if (request.op === 'list') return { items: refs() };
	if (request.op === 'extension.pair') {
		addPairing(request.publicKey ?? '', request.label ?? '');
		return { paired: true };
	}
	if (request.op === 'extension.unlock')
		return accountKey()
			.then((key) => ({ accountKey: key }))
			.catch(() => ({ error: 'locked' as const }));
	const { field } = fieldOf(request.itemId, request.fieldId)!;
	// The current code only: the otpauth seed is the long-term second factor.
	if (field.type === 'totp')
		return cryptoApi
			.totpCode(
				typeof field.value === 'string' ? field.value : '',
				Math.floor(Date.now() / 1000)
			)
			.then(({ code }) => ({ value: code, type: field.type }))
			.catch(() => ({ error: 'unsupported' as const }));
	return { value: valueOf(field), type: field.type };
}

async function send(request: IpcRequest, answer: Answer) {
	await invoke('ipc_answer', {
		requestId: request.requestId,
		answer,
	}).catch(() => {});
}

/// The dialog's answer to the request it showed (`requestId`): another
/// request, or an approval within `GUARD_MS` of showing, does nothing.
export async function answer(decision: Decision, requestId: number) {
	const request = ipc.request;
	if (request?.requestId !== requestId) return;
	if (decision !== 'deny' && Date.now() - shownAt < GUARD_MS) return;
	ipc.request = null;
	clearTimeout(closing);
	if (decision === 'deny') return send(request, { error: 'denied' });
	const grant = grantOf(request);
	if (decision === 'untilLock' && grant) untilLock.add(grant);
	await send(request, await result(request));
}

function show(request: IpcRequest) {
	if (latest !== request) return;
	ipc.request = request;
	shownAt = Date.now();
	clearTimeout(closing);
	// Rust gives up after its 60 s; the dialog goes with it.
	closing = setTimeout(() => {
		if (ipc.request?.requestId === request.requestId) ipc.request = null;
	}, WAIT_MS);
	void invoke('ipc_show').catch(() => {});
}

/// Switches `list` and `read` on or off; the choice is kept for the next
/// start.
export async function setIpcEnabled(on: boolean) {
	if (on) localStorage.setItem(ENABLED, '1');
	else localStorage.removeItem(ENABLED);
	ipc.enabled = on;
	ipc.status = await invoke<AgentStatus>('ipc_enable', { on }).catch(() => ({
		running: false,
		address: null,
		error: 'failed' as const,
	}));
}

/// At start: the stored switch, the account for `hello` on every change,
/// the requests from Rust.
export async function startIpc() {
	const vault = useVaultStore();
	watch(
		() => [session.server, session.userId],
		() => untilLock.clear()
	);
	watch(
		() => vault.status,
		(status) => {
			if (status === 'unlocked') return;
			untilLock.clear();
			// Rust ends the request itself (`locked`).
			ipc.request = null;
		}
	);
	watch(
		() =>
			JSON.stringify(
				session.server && session.userId
					? {
							server: session.server,
							userId: session.userId,
							unlocked: unlocked(),
						}
					: null
			),
		(account) =>
			void invoke('ipc_account', { account: JSON.parse(account) }).catch(
				() => {}
			),
		{ immediate: true }
	);
	void listen<IpcRequest>('ipc://request', ({ payload }) => {
		// A new request means Rust is done with the shown one: the dialog
		// closes first and opens on the next tick with the new one.
		latest = payload;
		const replaced = ipc.request !== null;
		ipc.request = null;
		const refused = refusal(payload);
		if (refused) return void send(payload, refused);
		const grant = grantOf(payload);
		const trusted =
			payload.op === 'extension.unlock' && extension.settings.trust;
		if (trusted || (grant && untilLock.has(grant)))
			return void result(payload).then((a) => send(payload, a));
		if (!replaced) return show(payload);
		setTimeout(() => show(payload), 0);
	});
	await setIpcEnabled(localStorage.getItem(ENABLED) === '1');
	await startExtension();
}
