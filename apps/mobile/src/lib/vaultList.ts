import {
	countIn,
	subtree,
	toTree,
	type Branch,
	type Node,
} from '@wirevault/client/lib/tree';
import type {
	DecryptedItem,
	Meta,
	OrgMeta,
	SharedInfo,
	VaultInfo,
} from '@wirevault/client/stores/items';
import { fieldsOf, fold, str, subtitle } from '@wirevault/ui/itemText';

// The vault list (M-Tresor), its scopes (M-Tresor-wechseln) and the search
// (M-Suche): pure functions over the decrypted items of the items store.

export type Scope =
	| { kind: 'all' | 'favorites' | 'shared' }
	| { kind: 'vault' | 'collection'; id: string }
	// Two vaults can hold the same folder id.
	| { kind: 'folder'; vaultId: string; id: string };

/// The own collections (`orgId` and `name` null) or those of an org.
export type CollectionGroup = {
	orgId: string | null;
	name: string | null;
	nodes: Node[];
};

export type Lists = {
	vaults: VaultInfo[];
	items: Map<string, DecryptedItem>;
	metas: Map<string, Meta>;
	orgMetas: Map<string, OrgMeta>;
	collections: CollectionGroup[];
	shared: Map<string, SharedInfo>;
};

const RECENT = 3;

const live = (items: Map<string, DecryptedItem>) =>
	[...items.values()].filter((e) => !e.deletedAt);

const byTitle = (a: DecryptedItem, b: DecryptedItem) =>
	a.item.title.localeCompare(b.item.title);

const byName = (a: { name: string }, b: { name: string }) =>
	a.name.localeCompare(b.name);

const foldersOf = (lists: Lists, vaultId: string) =>
	lists.vaults.find((v) => v.id === vaultId)?.folders ?? [];

const groupOf = (lists: Lists, collection: string) =>
	lists.collections.find((g) => g.nodes.some((n) => n.id === collection));

/// The collections of `group` that item `id` is in.
const assigned = (lists: Lists, group: CollectionGroup, id: string) =>
	(group.orgId ? lists.orgMetas : lists.metas).get(id)?.collections ?? [];

/// The live items a scope shows; a folder and a collection with those of
/// their sublevels.
export function inScope(lists: Lists, scope: Scope): DecryptedItem[] {
	const all = live(lists.items);
	switch (scope.kind) {
		case 'all':
			return all;
		case 'favorites':
			return all.filter((e) => lists.metas.get(e.id)?.favorite);
		case 'shared':
			return all.filter((e) => lists.shared.has(e.id));
		case 'vault':
			return all.filter((e) => e.vaultId === scope.id);
		case 'folder': {
			const within = subtree(scope.id, foldersOf(lists, scope.vaultId));
			return all.filter((e) => {
				if (e.vaultId !== scope.vaultId) return false;
				const folder = lists.orgMetas.get(e.id)?.folderId;
				return !!folder && within.has(folder);
			});
		}
		case 'collection': {
			const group = groupOf(lists, scope.id);
			if (!group) return [];
			const within = subtree(scope.id, group.nodes);
			return all.filter((e) =>
				assigned(lists, group, e.id).some((id) => within.has(id))
			);
		}
	}
}

/// M-Tresor: the last used items first (at most three), then all others by
/// title.
export function sections(entries: DecryptedItem[], metas: Map<string, Meta>) {
	const used = (e: DecryptedItem) =>
		Date.parse(metas.get(e.id)?.lastUsedAt ?? '') || 0;
	const recent = entries
		.filter((e) => used(e) > 0)
		.sort((a, b) => used(b) - used(a))
		.slice(0, RECENT);
	const ids = new Set(recent.map((e) => e.id));
	return {
		recent,
		rest: entries.filter((e) => !ids.has(e.id)).sort(byTitle),
	};
}

/// `path`: the names from the top (a folder's begin with its vault).
export type ScopeChoice = {
	scope: Scope;
	name: string;
	path: string;
	level: number;
	count: number;
	icon?: string | null;
};

/// `nodes` as rows, each above its sublevels, below the names `above`.
function treeRows(
	nodes: Node[],
	placed: string[][],
	above: string[],
	scope: (id: string) => Scope
) {
	const counts = countIn(nodes, placed);
	const rows: ScopeChoice[] = [];
	const walk = (branches: Branch[], names: string[]) => {
		for (const { id, name, children } of branches) {
			const path = [...names, name];
			rows.push({
				scope: scope(id),
				name,
				path: path.join(' / '),
				level: names.length,
				count: counts.get(id) ?? 0,
			});
			walk(children, path);
		}
	};
	walk(toTree(nodes), above);
	return rows;
}

/// M-Tresor-wechseln: the vaults, each above its folders, and the groups of
/// collections, with their counts; "all", favorites and shared are the
/// caller's (they carry texts).
export function scopeChoices(lists: Lists) {
	const all = live(lists.items);
	// The folder of each entry, per vault.
	const placed = new Map<string, string[][]>();
	for (const { id, vaultId } of all) {
		const folder = lists.orgMetas.get(id)?.folderId;
		const list = placed.get(vaultId) ?? [];
		list.push(folder ? [folder] : []);
		placed.set(vaultId, list);
	}
	return {
		all: all.length,
		favorites: all.filter((e) => lists.metas.get(e.id)?.favorite).length,
		shared: all.filter((e) => lists.shared.has(e.id)).length,
		vaults: [...lists.vaults].sort(byName).flatMap((v): ScopeChoice[] => {
			const entries = placed.get(v.id) ?? [];
			return [
				{
					scope: { kind: 'vault', id: v.id },
					name: v.name,
					path: v.name,
					level: 0,
					count: entries.length,
					icon: v.icon,
				},
				...treeRows(v.folders, entries, [v.name], (id) => ({
					kind: 'folder',
					vaultId: v.id,
					id,
				})),
			];
		}),
		collections: lists.collections.map((group) => ({
			orgId: group.orgId,
			name: group.name,
			rows: treeRows(
				group.nodes,
				all.map((e) => assigned(lists, group, e.id)),
				[],
				(id) => ({ kind: 'collection', id })
			),
		})),
	};
}

/// The name of a vault, folder or collection scope; null for the others
/// (texts) or one that is gone.
export function scopeName(lists: Lists, scope: Scope): string | null {
	const named = (nodes: { id: string; name: string }[], id: string) =>
		nodes.find((n) => n.id === id)?.name ?? null;
	switch (scope.kind) {
		case 'vault':
			return named(lists.vaults, scope.id);
		case 'folder':
			return named(foldersOf(lists, scope.vaultId), scope.id);
		case 'collection':
			return named(groupOf(lists, scope.id)?.nodes ?? [], scope.id);
		default:
			return null;
	}
}

/// What the list shows for `scope`: a folder that is gone falls back to its
/// vault, a vault or collection that is gone to all items.
export function currentScope(lists: Lists, scope: Scope): Scope {
	if (!('id' in scope) || scopeName(lists, scope) !== null) return scope;
	return scope.kind === 'folder'
		? currentScope(lists, { kind: 'vault', id: scope.vaultId })
		: { kind: 'all' };
}

/// One text per scope, for keys and comparing.
export const scopeKey = (scope: Scope) =>
	[
		scope.kind,
		...('vaultId' in scope ? [scope.vaultId] : []),
		...('id' in scope ? [scope.id] : []),
	].join(':');

/// What the search looks at: title, username, website and the other text,
/// URL and e-mail fields, tags and `names` (its folder and collections);
/// never a concealed value (as the web app's search).
const haystack = (
	entry: DecryptedItem,
	meta: Meta | undefined,
	names: string[]
) =>
	fold(
		[
			entry.item.title,
			...fieldsOf(entry.item)
				.filter((f) => ['text', 'url', 'email'].includes(f.type))
				.map((f) => str(f)),
			...(meta?.tags ?? []),
			...names,
		].join('\n')
	);

export type SearchIndex = { entry: DecryptedItem; text: string }[];

/// Built once per change of the items, so typing only compares strings.
export function searchIndex(lists: Lists): SearchIndex {
	const names = (nodes: Node[]) => new Map(nodes.map((n) => [n.id, n.name]));
	const folders = new Map(lists.vaults.map((v) => [v.id, names(v.folders)]));
	const groups = lists.collections.map((group) => ({
		group,
		names: names(group.nodes),
	}));
	return live(lists.items)
		.sort(byTitle)
		.map((entry) => {
			const folder = lists.orgMetas.get(entry.id)?.folderId ?? '';
			return {
				entry,
				text: haystack(entry, lists.metas.get(entry.id), [
					folders.get(entry.vaultId)?.get(folder) ?? '',
					...groups.flatMap((g) =>
						assigned(lists, g.group, entry.id).map(
							(id) => g.names.get(id) ?? ''
						)
					),
				]),
			};
		});
}

/// The hits for `query` of type `type` (null: every type), by title.
export function search(index: SearchIndex, query: string, type: string | null) {
	const needle = fold(query.trim());
	return index
		.filter(
			(x) =>
				(!type || x.entry.item.type === type) &&
				(!needle || x.text.includes(needle))
		)
		.map((x) => x.entry);
}

const BUILTIN_TYPES = [
	'login',
	'note',
	'card',
	'identity',
	'sshKey',
	'apiCredential',
	'server',
	'database',
	'wifi',
	'license',
	'certificate',
	'kubeconfig',
];

/// The search's type chips: the built-in types the items have, in the
/// order of the type list.
export function searchTypes(index: SearchIndex) {
	const present = new Set(index.map((x) => x.entry.item.type));
	return BUILTIN_TYPES.filter((type) => present.has(type));
}

/// The line under the title (`subtitle` of the shared item texts).
export const itemSubtitle = (entry: DecryptedItem) => subtitle(entry.item);

/// The two letters of an item's tile: the first letters of the first two
/// words (or camel-case parts), else the first two letters.
export function initials(title: string) {
	const parts = title
		.trim()
		.split(/[\s._-]+|(?=[A-Z])/u)
		.filter(Boolean);
	const letters =
		parts.length > 1
			? parts[0][0] + parts[1][0]
			: [...(parts[0] ?? '')].slice(0, 2).join('');
	return letters.toUpperCase();
}

/// The first password of an item (M-Suche copies it), or ''.
export const passwordOf = (entry: DecryptedItem) =>
	str(
		fieldsOf(entry.item).find(
			(f) =>
				f.type === 'concealed' &&
				(f.role === 'password' || f.id === 'password')
		)
	);
