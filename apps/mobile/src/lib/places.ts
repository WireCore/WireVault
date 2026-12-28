import { errorCode } from '@wirevault/client/lib/errors';
import { subtree, type Node } from '@wirevault/client/lib/tree';
import { canWrite } from '@wirevault/client/model';
import { useDataStore, type DataScope } from '@wirevault/client/stores/data';
import {
	useItemsStore,
	type DecryptedItem,
	type VaultInfo,
} from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { canChangeMeta } from './itemView';
import { loadVault } from './vaultData';
import type { Scope } from './vaultList';

// Creating, renaming, moving and deleting folders and collections: who may,
// where a new one goes, and the change itself (as the web app's dialogs).

/// Where a folder or collection lives: its vault, or whose collections.
export type Area =
	| { kind: 'folder'; vaultId: string }
	| { kind: 'collection'; scope: DataScope };

/// What the sheet does. `id`: made by the caller for a new one, so a second
/// try after a lost answer meets the first. `parentId` null: the top level.
export type NodeEdit = {
	mode: 'new' | 'rename' | 'move' | 'delete';
	area: Area;
	id: string;
	name: string;
	parentId: string | null;
};

// What the core allows, in characters.
const MAX_NAME = { folder: 200, collection: 100 };

export const areaKey = (area: Area) =>
	area.kind === 'folder'
		? area.vaultId
		: area.scope.kind === 'org'
			? area.scope.orgId
			: 'user';

/// Whether the folders of a vault, and its entries' places, may change here
/// and now; they never wait for the server.
export const canArrange = (
	{ vaults }: { vaults: VaultInfo[] },
	vaultId: string,
	readOnly: boolean,
	offline: boolean
) =>
	!readOnly &&
	!offline &&
	canWrite(vaults, vaultId) &&
	!vaults.find((v) => v.id === vaultId)?.foldersUnreadable;

/// Where a new collection may go; with `entry`: one the entry could be put
/// into (the own ones, or its org's with write right in its vault).
export function newScopes(
	readOnly: boolean,
	entry?: DecryptedItem
): DataScope[] {
	const items = useItemsStore();
	const { canEdit } = useDataStore();
	const org = items.vaults.find((v) => v.id === entry?.vaultId)?.orgId;
	if (readOnly || (entry && !canChangeMeta(items, entry, readOnly)))
		return [];
	return [
		{ kind: 'user' } as const,
		...useOrgsStore()
			.orgs.filter(
				(o) =>
					!entry ||
					(o.id === org && canWrite(items.vaults, entry.vaultId))
			)
			.map((o) => ({ kind: 'org', orgId: o.id }) as const),
	].filter(canEdit);
}

/// The areas whose folders or collections may change.
export function areasOf(kind: Area['kind'], readOnly: boolean): Area[] {
	if (kind === 'collection')
		return newScopes(readOnly).map((scope) => ({ kind, scope }));
	const items = useItemsStore();
	return items.vaults
		.filter((v) => canArrange(items, v.id, readOnly, false))
		.map((v) => ({ kind, vaultId: v.id }));
}

/// The folders of a vault or the collections of a scope, as they are now.
export const nodesOf = (area: Area): Node[] =>
	area.kind === 'folder'
		? (useItemsStore().vaults.find((v) => v.id === area.vaultId)?.folders ??
			[])
		: useDataStore().collectionNodes(area.scope);

/// Where a new one starts: in the vault, folder or collection the list
/// shows, else at the top of the private vault or the own collections; null
/// if there is no area to put it.
export function preset(areas: Area[], current: Scope) {
	for (const area of areas) {
		if (current.kind === 'vault' && areaKey(area) === current.id)
			return { area, parentId: null };
		if (
			current.kind === area.kind &&
			(current.kind !== 'folder' || areaKey(area) === current.vaultId) &&
			nodesOf(area).some((n) => n.id === current.id)
		)
			return { area, parentId: current.id };
	}
	const { vaults } = useItemsStore();
	const area =
		areas.find(
			(a) =>
				a.kind === 'collection' ||
				!vaults.find((v) => v.id === a.vaultId)?.orgId
		) ?? areas[0];
	return area ? { area, parentId: null } : null;
}

async function send({ mode, area, id, parentId }: NodeEdit, name: string) {
	// Runs on the state as stored: what this change does not name stays as
	// others left it, and what they deleted stays deleted. A new one is there
	// already if only the answer was lost.
	const check = (nodes: Node[]) => {
		const has = (one: string) => nodes.some((n) => n.id === one);
		if (
			(mode !== 'new' && !has(id)) ||
			((mode === 'new' || mode === 'move') && parentId && !has(parentId))
		)
			throw new Error('ITEM_NOT_FOUND');
	};
	if (area.kind === 'folder')
		return useItemsStore().changeFolders(area.vaultId, (list) => {
			check(list);
			if (mode === 'delete') {
				const gone = subtree(id, list);
				return list.filter((f) => !gone.has(f.id));
			}
			const change = {
				...(mode !== 'move' && { name }),
				...(mode !== 'rename' && { parentId }),
			};
			return list.some((f) => f.id === id)
				? list.map((f) => (f.id === id ? { ...f, ...change } : f))
				: [...list, { id, parentId, name }];
		});
	const data = useDataStore();
	const nodes = data.collectionNodes(area.scope);
	check(nodes);
	if (mode === 'delete') return data.deleteCollection(area.scope, id);
	const live = nodes.find((n) => n.id === id);
	await data.saveCollection(
		area.scope,
		live ? id : null,
		mode === 'move' ? live!.name : name,
		mode === 'rename' ? live!.parentId : parentId,
		live ? undefined : id
	);
	if (live) return;
	// Stored by an earlier try whose answer was lost, it still has what was
	// typed then.
	const made = data.collectionNodes(area.scope).find((n) => n.id === id);
	if (made && (made.name !== name || (made.parentId ?? null) !== parentId))
		await data.saveCollection(area.scope, id, name, parentId);
}

// Gone or changed elsewhere, so what is shown here is old.
const STALE = ['ITEM_NOT_FOUND', 'IT-NF', 'S-CF', 'FOLDER_CYCLE'];

/// Carries out `edit`. A name that is empty or too long never goes out
/// (`NAME_EMPTY`, `NAME_TOO_LONG`); a refusal because of a change elsewhere
/// loads the vault again before it is thrown on.
export async function saveNode(edit: NodeEdit) {
	const name = edit.name.trim();
	if (edit.mode === 'new' || edit.mode === 'rename') {
		if (!name) throw new Error('NAME_EMPTY');
		if ([...name].length > MAX_NAME[edit.area.kind])
			throw new Error('NAME_TOO_LONG');
	}
	try {
		await send(edit, name);
	} catch (error) {
		const code = errorCode(error) ?? (error as Error).message;
		if (STALE.includes(code)) await loadVault();
		// The server's word for what the client calls ITEM_NOT_FOUND.
		throw code === 'IT-NF'
			? new Error('ITEM_NOT_FOUND', { cause: error })
			: error;
	}
}
