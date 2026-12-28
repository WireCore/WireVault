import { watch } from 'vue';
import { canWrite } from '../model';
import { useDataStore } from '../stores/data';
import { useItemsStore, type Meta } from '../stores/items';
import { useVaultStore } from '../stores/vault';
import { errorCode } from './errors';
import { unreachable } from './offlineCache';
import { pathOf, subtree, type Node } from './tree';

/// The personal folders from before a vault had its own (`items.folders`,
/// `Meta.folderId`) become folders of the user's private vaults and, for
/// entries of any other vault, personal collections. The server sees only
/// ciphertext, so the web and the desktop app do it after an unlock.
///
/// Folders and collections keep the id of the old folder and every step first
/// makes the target, then assigns, then clears `folderId`. So a run may end
/// anywhere, and two devices may run at once: the next run goes on from what
/// the server has. What cannot be converted now keeps its old folder.

const USER = { kind: 'user' } as const;
// The limit of a collection's name; a folder may have 200.
const MAX_COLLECTION_NAME = 100;
// The server allows 600 requests a minute, a step takes about two: after
// `PORTION` steps a pause, so that the user's own requests still pass.
const PORTION = 100;
const PAUSE_MS = 30_000;
// Failures of one folder or entry. Any other holds for all of its vault (or
// for all collections): nothing more is sent there in this run.
const SINGLE = [
	'IT-NF',
	'IT-EX',
	'F-NF',
	'S-CF',
	'FOLDER_CYCLE',
	'FOLDER_TOO_DEEP',
	'ITEM_INVALID',
	'ITEM_NOT_FOUND',
	'ITEM_TOO_LARGE',
	'ITEM_UNREADABLE',
	'META_TOO_LARGE',
	'ORG_META_UNREADABLE',
];
// Signed out, over the rate limit, or no server: the run ends.
const ends = (error: unknown) =>
	[401, 429].includes((error as { status?: number })?.status ?? 0) ||
	unreachable(error);

class Ended extends Error {}

let current:
	{ alive: () => boolean; result: Promise<{ left: number }> } | undefined;

/// Converts what it can; `left` counts the old folders and the entries that
/// still wait for a later run. One run at a time: a call meanwhile gets that
/// one's result. Never rejects.
export function convertFolders(): Promise<{ left: number }> {
	if (current?.alive()) return current.result;
	const items = useItemsStore();
	const vault = useVaultStore();
	if (
		!items.folders.length &&
		![...items.metas.values()].some((m) => m.folderId)
	)
		return Promise.resolve({ left: 0 });
	const unlocked = items.unlockCheck();
	// The first collection makes the user's data vault, with a grant to the
	// account key: while that key is replaced it would make the server refuse
	// the replacement (409 K-SET).
	const alive = () => unlocked() && !vault.accountRotating;
	const run = {
		alive,
		result: convert(alive).finally(() => {
			if (current === run) current = undefined;
		}),
	};
	current = run;
	return run.result;
}

/// Runs the conversion after every load, so first after the unlock. Its own
/// loads start none: a run is going on then.
export function startFolderConversion() {
	const items = useItemsStore();
	watch(
		() => items.items,
		() => void convertFolders()
	);
}

async function convert(alive: () => boolean) {
	const items = useItemsStore();
	const data = useDataStore();
	const old = items.folders.map((f) => ({ ...f }));
	const privateVaults = () => items.vaults.filter((v) => !v.orgId);

	// The levels down to an old folder. One that went already (an entry that
	// was out of reach until now) is found by its id where it went to.
	function pathTo(id: string): Node[] | undefined {
		const path = pathOf<Node>(id, old);
		if (path.length) return path;
		for (const v of privateVaults()) {
			const moved = pathOf(id, v.folders);
			if (moved.length) return moved;
		}
		const collection = pathOf(id, data.collectionNodes(USER));
		return collection.length ? collection : undefined;
	}
	/// The entries still in an old folder, by folder. A folder that is known
	/// nowhere was deleted long ago: that is the top level.
	function waiting() {
		const byFolder = new Map<string, string[]>();
		for (const [id, { folderId }] of items.metas) {
			if (!folderId) continue;
			const ids = byFolder.get(folderId);
			if (ids) ids.push(id);
			else byFolder.set(folderId, [id]);
		}
		return [...byFolder].filter(
			([folderId]) => items.sortingUnreadable || pathTo(folderId)
		);
	}
	const count = () =>
		waiting().reduce(
			(sum, [, ids]) => sum + ids.length,
			items.folders.length
		);
	const before = count();

	// null: a personal collection. undefined: cannot be told or done now.
	function targetOf(id: string): string | null | undefined {
		if (items.pending.some((e) => e.itemId === id)) return undefined;
		if (items.shared.has(id)) return null;
		const vaultId = (items.items.get(id) ?? items.unreadable.get(id))
			?.vaultId;
		// Not shown: in a locked private vault, or in one that is not private.
		if (!vaultId) return items.locked.length ? undefined : null;
		const vault = items.vaults.find((v) => v.id === vaultId);
		return vault && (vault.orgId ? null : vaultId);
	}

	const check = () => {
		if (!alive()) throw new Ended();
	};
	const refused = new Set<string | null>();
	let steps = 0;
	/// Whether `action` for `target` went through.
	async function step(target: string | null, action: () => Promise<unknown>) {
		if (refused.has(target)) return false;
		if (++steps % PORTION === 0)
			await new Promise((done) => setTimeout(done, PAUSE_MS));
		check();
		try {
			await action();
			return true;
		} catch (error) {
			check();
			if (ends(error)) throw new Ended();
			const code = errorCode(error) ?? (error as Error)?.message;
			if (!SINGLE.includes(code)) refused.add(target);
			return false;
		}
	}

	async function makeFolder(vaultId: string, path: Node[]) {
		const vault = items.vaults.find((v) => v.id === vaultId);
		if (
			!vault ||
			vault.rotating ||
			vault.foldersUnreadable ||
			!canWrite(items.vaults, vaultId)
		)
			throw new Error('VAULT_NOT_READY');
		const missing = (list: Node[]) =>
			path.filter((p) => !list.some((f) => f.id === p.id));
		if (missing(vault.folders).length)
			await items.changeFolders(vaultId, (list) => [
				...list,
				...missing(list),
			]);
	}

	const hasCollection = (id: string) =>
		data.collections(USER).some((c) => c.id === id);
	async function makeCollection(path: Node[]) {
		for (const { id, name, parentId } of path) {
			// Deleted by the user since: not made again.
			if (hasCollection(id) || items.isGone(id)) continue;
			check();
			await data.saveCollection(
				USER,
				null,
				[...name].slice(0, MAX_COLLECTION_NAME).join(''),
				parentId,
				id
			);
		}
	}

	// Clears `folderId`, unless it changed elsewhere meanwhile.
	const clear = (id: string, folderId: string, collections: string[]) =>
		items.setMeta(id, (m: Meta) =>
			m.folderId === folderId
				? {
						folderId: null,
						collections: [
							...new Set([...m.collections, ...collections]),
						],
					}
				: {}
		);

	// Not moved to another folder since the run began: that one is for the
	// next run.
	const planned = (id: string, folderId: string) =>
		items.metas.get(id)?.folderId === folderId;

	async function assign(
		id: string,
		folderId: string,
		vaultId: string | null
	) {
		if (!planned(id, folderId)) return;
		if (!vaultId)
			return clear(
				id,
				folderId,
				items.isGone(folderId) ? [] : [folderId]
			);
		await items.placeUnplaced(id, folderId);
		check();
		// Moved to another vault meanwhile: the next run looks again.
		if (items.placeOf(id)) await clear(id, folderId, []);
	}

	// Each level names the one before as its parent: no circle, and a parent
	// that is gone is the top level.
	const levels = (path: Node[]): Node[] =>
		path.map(({ id, name }, at) => ({
			id,
			parentId: path[at - 1]?.id ?? null,
			name,
		}));
	// The parent may be one of the folders that do not open.
	const cut = (path: Node[]) => items.sortingUnreadable && !!path[0].parentId;

	async function entries() {
		for (const [folderId, ids] of waiting()) {
			const path = pathTo(folderId);
			if (!path || cut(path)) continue;
			const made = new Map<string | null, boolean>();
			for (const id of ids) {
				const target = targetOf(id);
				if (target === undefined || !planned(id, folderId)) continue;
				// It keeps the place it has.
				if (target && items.placeOf(id)) {
					await step(target, () => clear(id, folderId, []));
					continue;
				}
				if (!made.has(target))
					made.set(
						target,
						await step(target, () =>
							target
								? makeFolder(target, levels(path))
								: makeCollection(levels(path))
						)
					);
				if (made.get(target))
					await step(target, () => assign(id, folderId, target));
			}
		}
	}

	async function leftovers() {
		// What does not open may point to any folder, or be where it went.
		if (items.sortingUnreadable || items.locked.length) return;
		const used = new Set([...items.metas.values()].map((m) => m.folderId));
		const converted = () => {
			const ids = [
				...data.collections(USER),
				...privateVaults().flatMap((v) => v.folders),
			].map((n) => n.id);
			return new Set([
				...ids,
				...old.map((f) => f.id).filter(items.isGone),
			]);
		};
		const first = privateVaults()[0]?.id;
		let done = converted();
		for (const { id } of old)
			if (
				first &&
				!done.has(id) &&
				![...subtree(id, old)].some((f) => used.has(f))
			)
				await step(first, () =>
					makeFolder(first, levels(pathOf(id, old)))
				);
		done = converted();
		for (const { id } of old)
			// The server deletes the subfolders too: all of them must be done.
			if (
				items.folders.some((f) => f.id === id) &&
				[...subtree(id, items.folders)].every(
					(f) => !used.has(f) && done.has(f)
				)
			)
				await step('folders', () => items.deleteFolder(id));
	}

	try {
		await entries();
		await leftovers();
	} catch {
		// Ended, or an error nobody expected: what is left waits.
	}
	return { left: alive() ? count() : before };
}
