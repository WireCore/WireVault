import type { ItemFields, SyncDto } from './vaultApi';

/// Offline edits of the desktop app (`createClient({ offlineEdits })`): an
/// item write made while the server is unreachable waits in the account's
/// queue and goes out, in order, once the server answers again. An entry is
/// the API call as it would have been sent: the sealed body, the item's
/// client id and the If-Match revision. Nothing in it is plain.

export type PendingKind = 'create' | 'update' | 'trash' | 'restore' | 'purge';

export type PendingEntry = {
	// The entry's own id (uuidv7): the queue's order.
	id: string;
	kind: PendingKind;
	itemId: string;
	vaultId: string;
	// If-Match; none for a create. An earlier entry of the same item that went
	// out sets it to that answer's revision.
	revision?: number;
	// `createItem`'s or `updateItem`'s body.
	body?:
		(ItemFields & { id: string }) | { data: string; schemaVersion: number };
	// update: the item as the edit started, sealed like the body; the merge's
	// base after a 409. create: the first content (for a create the server
	// took without the client learning it).
	base?: string;
	// update: the item key version body and base are sealed under.
	itemKeyVersion?: number;
	// Sent at least once without an answer: the server may have it.
	tried?: boolean;
	// The last attempt's error code; the entry waits for the next send.
	error?: string;
};

/// Where the host keeps an account's queue (`idbItem`).
export type PendingStore = {
	getValue(): Promise<PendingEntry[] | null>;
	setValue(value: PendingEntry[]): Promise<void>;
	removeValue(): Promise<void>;
};

let storeOf: (() => PendingStore) | null = null;

/// `createClient`: the host's queue of the connected account, or none (web
/// and extension: offline edits off).
export const setPendingStore = (store: (() => PendingStore) | null) =>
	void (storeOf = store);

/// The connected account's queue, bound when asked; null with offline edits
/// off.
export const pendingStore = () => storeOf?.() ?? null;

/// Adds `entry` to the queue. A later edit replaces the content still
/// waiting (its base stays the first edit's). An item made offline and
/// deleted offline leaves nothing; a purge drops the item's waiting edits.
/// `busy`: the entry being sent, which stays as it is.
export function queueUp(
	entries: PendingEntry[],
	entry: PendingEntry,
	busy?: string
) {
	const same = (e: PendingEntry) =>
		e.itemId === entry.itemId && e.id !== busy;
	const mine = entries.filter(same);
	const last = mine.at(-1);
	// Not into an entry sealed under another (or a gone) key: that one can no
	// longer go out, this one can.
	if (
		entry.kind === 'update' &&
		last?.error !== 'KEY_ROTATED' &&
		(last?.kind === 'create' ||
			(last?.kind === 'update' &&
				last.itemKeyVersion === entry.itemKeyVersion))
	)
		return entries.map((e) =>
			e === last ? { ...e, body: { ...e.body!, ...entry.body } } : e
		);
	if (entry.kind === 'trash' || entry.kind === 'purge') {
		const created = mine.find((e) => e.kind === 'create');
		// Never sent: nothing goes out. Perhaps taken: only the deletion.
		if (created)
			return created.tried
				? [
						...entries.filter((e) => !same(e)),
						{ ...entry, revision: 1 },
					]
				: entries.filter((e) => !same(e));
		if (entry.kind === 'purge')
			entries = entries.filter((e) => !(same(e) && e.kind === 'update'));
	}
	return [...entries, entry];
}

/// The sync answer with the queue's changes made: offline the vault shows
/// them, and a later edit starts from them.
export function withPending(sync: SyncDto, entries: PendingEntry[]): SyncDto {
	if (!entries.length) return sync;
	const items = new Map(sync.items.map((i) => [i.id, i]));
	const now = new Date().toISOString();
	for (const e of entries) {
		const item = items.get(e.itemId);
		if (e.kind === 'create' && e.body && 'itemKey' in e.body)
			items.set(e.itemId, {
				...e.body,
				vaultId: e.vaultId,
				revision: 1,
				deletedAt: null,
				purgedAt: null,
				updatedAt: now,
				editedAt: now,
			});
		else if (!item) continue;
		else if (
			e.kind === 'update' &&
			e.body &&
			// Sealed under a key a rotation replaced: `load` seals it again.
			(e.itemKeyVersion ?? item.itemKeyVersion) === item.itemKeyVersion
		)
			items.set(e.itemId, {
				...item,
				data: e.body.data,
				schemaVersion: e.body.schemaVersion,
			});
		else if (e.kind === 'trash')
			items.set(e.itemId, { ...item, deletedAt: item.deletedAt ?? now });
		else if (e.kind === 'restore')
			items.set(e.itemId, { ...item, deletedAt: null });
		else if (e.kind === 'purge') items.delete(e.itemId);
	}
	return { ...sync, items: [...items.values()] };
}
