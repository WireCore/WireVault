import type {
	DecryptedItem,
	Folder,
	Meta,
	SharedInfo,
	VaultInfo,
} from '@wirevault/client/stores/items';
import { fieldsOf, fold, str, subtitle } from '@wirevault/ui/itemText';

// The vault list (M-Tresor), its scopes (M-Tresor-wechseln) and the search
// (M-Suche): pure functions over the decrypted items of the items store.

export type Scope =
	| { kind: 'all' | 'favorites' | 'shared' }
	| { kind: 'vault' | 'folder'; id: string };

export type Lists = {
	vaults: VaultInfo[];
	items: Map<string, DecryptedItem>;
	metas: Map<string, Meta>;
	folders: Folder[];
	shared: Map<string, SharedInfo>;
};

const RECENT = 3;

const live = (items: Map<string, DecryptedItem>) =>
	[...items.values()].filter((e) => !e.deletedAt);

const byTitle = (a: DecryptedItem, b: DecryptedItem) =>
	a.item.title.localeCompare(b.item.title);

/// The folder and all its subfolders.
export function withSubfolders(id: string, folders: Folder[]) {
	const ids = new Set([id]);
	for (let size = 0; size !== ids.size;) {
		size = ids.size;
		for (const f of folders)
			if (f.parentId && ids.has(f.parentId)) ids.add(f.id);
	}
	return ids;
}

/// The live items a scope shows.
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
			const tree = withSubfolders(scope.id, lists.folders);
			return all.filter((e) => {
				const folder = lists.metas.get(e.id)?.folderId;
				return !!folder && tree.has(folder);
			});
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

export type ScopeChoice = { scope: Scope; name: string; count: number };

/// M-Tresor-wechseln: the vaults and folders with their counts; "all",
/// favorites and shared are the caller's (they carry texts).
export function scopeChoices(lists: Lists) {
	const count = (scope: Scope) => inScope(lists, scope).length;
	const named = (kind: 'vault' | 'folder', id: string, name: string) => ({
		scope: { kind, id },
		name,
		count: count({ kind, id }),
	});
	return {
		all: count({ kind: 'all' }),
		favorites: count({ kind: 'favorites' }),
		shared: count({ kind: 'shared' }),
		vaults: lists.vaults
			.map((v) => ({ ...named('vault', v.id, v.name), icon: v.icon }))
			.sort((a, b) => a.name.localeCompare(b.name)),
		folders: lists.folders
			.map((f) => named('folder', f.id, f.name))
			.sort((a, b) => a.name.localeCompare(b.name)),
	};
}

/// The name of a vault or folder scope; null for the others (texts) or a
/// vault or folder that is gone.
export function scopeName(lists: Lists, scope: Scope): string | null {
	if (scope.kind === 'vault')
		return lists.vaults.find((v) => v.id === scope.id)?.name ?? null;
	if (scope.kind === 'folder')
		return lists.folders.find((f) => f.id === scope.id)?.name ?? null;
	return null;
}

/// What the search looks at: title, username, website and the other text,
/// URL and e-mail fields, tags and the folder; never a concealed value (as
/// the web app's search).
function haystack(
	entry: DecryptedItem,
	meta: Meta | undefined,
	folders: Folder[]
) {
	const folder = folders.find((f) => f.id === meta?.folderId)?.name ?? '';
	return fold(
		[
			entry.item.title,
			...fieldsOf(entry.item)
				.filter((f) => ['text', 'url', 'email'].includes(f.type))
				.map((f) => str(f)),
			...(meta?.tags ?? []),
			folder,
		].join('\n')
	);
}

export type SearchIndex = { entry: DecryptedItem; text: string }[];

/// Built once per change of the items, so typing only compares strings.
export function searchIndex(lists: Lists): SearchIndex {
	return live(lists.items)
		.sort(byTitle)
		.map((entry) => ({
			entry,
			text: haystack(entry, lists.metas.get(entry.id), lists.folders),
		}));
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
