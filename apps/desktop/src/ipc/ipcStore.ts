import { reactive, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { FieldJs } from '@wirevault/core-wasm';
import { useDataStore } from '@wirevault/client/stores/data';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { GUARD_MS, type AgentStatus, type Process } from '../agent/agentStore';
import { session } from '../session';

/// The local socket's side in the WebView (desktop integration for the CLI
/// and WireTerm); Rust serves the socket (`src-tauri/src/ipc`) and holds no
/// vault data. It asks here for the refs of `list` and the one value of
/// `read`, which go out only after the user's approval.
///
/// Approvals are per program (the path of its executable) and op:
/// "Einmal", "Bis zum Sperren" (in memory until the vault locks or the
/// account changes; for `read` only for fields of the same item) and
/// "Ablehnen". A program without a known path gets no "Bis zum Sperren".
///
/// `read` hands out every field type but `passkey` (`unsupported`), and of
/// an `sshKey` only the public key. Whether the socket runs is per device.

/// `ipc://request`: `itemId` and `fieldId` only for `read`.
export type IpcRequest = {
	requestId: number;
	op: 'list' | 'read';
	itemId: string | null;
	fieldId: string | null;
	process: Process;
};

export type Decision = 'once' | 'untilLock' | 'deny';

type Answer =
	| { error: 'locked' | 'denied' | 'not_found' | 'unsupported' }
	| { items: Ref[] }
	| { value: string };

/// `Ref` in crates/desktop-ipc: never a value.
export type Ref = {
	vaultId: string;
	itemId: string;
	title: string;
	fields: { id: string; label: string | null; type: string }[];
};

const ENABLED = 'wirevault:ipc:enabled';
// How long Rust waits for an answer (ipc/approvals.rs).
const WAIT_MS = 60_000;

export const ipc = reactive({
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
export const grantOf = (request: IpcRequest) =>
	request.process.path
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
/// connected account's items, never a value.
export function refs(): Ref[] {
	const data = useDataStore();
	return [...useItemsStore().items.values()]
		.filter((entry) => !entry.deletedAt)
		.map(({ id, vaultId, item }) => {
			const template = data
				.templateFor(item.type, vaultId)
				?.sections.flatMap((s) => s.fields);
			return {
				vaultId,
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
/// its public key, other values (an address, a boolean) as JSON.
export function valueOf(field: FieldJs): string {
	if (field.type === 'sshKey')
		return (field.value as { publicKey?: string } | null)?.publicKey ?? '';
	if (field.value === undefined || field.value === null) return '';
	return typeof field.value === 'string'
		? field.value
		: JSON.stringify(field.value);
}

// Answered without a dialog: locked, no such field, a passkey.
function refusal(request: IpcRequest): Answer | null {
	if (!unlocked()) return { error: 'locked' };
	if (request.op === 'list') return null;
	const found = fieldOf(request.itemId, request.fieldId);
	if (!found) return { error: 'not_found' };
	if (found.field.type === 'passkey') return { error: 'unsupported' };
	return null;
}

function result(request: IpcRequest): Answer {
	const refused = refusal(request);
	if (refused) return refused;
	if (request.op === 'list') return { items: refs() };
	return { value: valueOf(fieldOf(request.itemId, request.fieldId)!.field) };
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
	await send(request, result(request));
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

/// Starts or stops the socket; the choice is kept for the next start.
export async function setIpcEnabled(on: boolean) {
	if (on) localStorage.setItem(ENABLED, '1');
	else localStorage.removeItem(ENABLED);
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
		if (grant && untilLock.has(grant))
			return void send(payload, result(payload));
		if (!replaced) return show(payload);
		setTimeout(() => show(payload), 0);
	});
	await setIpcEnabled(localStorage.getItem(ENABLED) === '1');
}
