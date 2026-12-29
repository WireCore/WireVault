/// Folders of a vault and collections: flat lists whose entries name their
/// parent. A parent that is not in the list counts as the top level, and a
/// circle in the data ends at the first repeat.

export type Node = {
	id: string;
	parentId: string | null;
	name: string;
	/// Its own picture or icon, unchecked: read with `itemIcon`.
	icon?: unknown;
};
export type Branch<T extends Node = Node> = T & { children: Branch<T>[] };

const byName = (a: { name: string }, b: { name: string }) =>
	a.name.localeCompare(b.name);

const index = <T extends Node>(nodes: readonly T[]) =>
	new Map(nodes.map((n) => [n.id, n]));

/// `id` and everything below it, each parent before its children.
export function subtree(id: string, nodes: readonly Node[]) {
	const ids = new Set([id]);
	for (let size = 0; size !== ids.size;) {
		size = ids.size;
		for (const n of nodes)
			if (n.parentId && ids.has(n.parentId)) ids.add(n.id);
	}
	return ids;
}

function walk<T extends Node>(id: string, known: Map<string, T>) {
	const path = new Set<T>();
	let node = known.get(id);
	while (node && !path.has(node)) {
		path.add(node);
		node = node.parentId ? known.get(node.parentId) : undefined;
	}
	return [...path].reverse();
}

/// The nodes from the top level down to `id`, itself included; empty for an
/// unknown one.
export const pathOf = <T extends Node>(id: string, nodes: readonly T[]) =>
	walk(id, index(nodes));

/// The nodes as `Parent / Child` options by path, without `skip` and
/// everything below it.
export function pathOptions(nodes: readonly Node[], skip?: string) {
	const out = skip ? subtree(skip, nodes) : new Set<string>();
	const known = index(nodes);
	return nodes
		.filter((n) => !out.has(n.id))
		.map((n) => ({
			value: n.id,
			label: walk(n.id, known)
				.map((p) => p.name)
				.join(' / '),
		}))
		.sort((a, b) => a.label.localeCompare(b.label));
}

/// The nested form, by name on every level. Every node is in it once: a
/// circle hangs from its first node, after the real top level.
export function toTree<T extends Node>(nodes: readonly T[]): Branch<T>[] {
	const sorted = [...nodes].sort(byName);
	const known = index(nodes);
	const below = new Map<string | null, T[]>();
	for (const n of sorted) {
		const parent = n.parentId && known.has(n.parentId) ? n.parentId : null;
		const list = below.get(parent);
		if (list) list.push(n);
		else below.set(parent, [n]);
	}
	const seen = new Set<string>();
	const grow = (list: T[]): Branch<T>[] =>
		list
			.filter((n) => !seen.has(n.id))
			.map((n) => {
				seen.add(n.id);
				return { ...n, children: grow(below.get(n.id) ?? []) };
			});
	return [
		...grow(below.get(null) ?? []),
		...sorted.flatMap((n) => grow([n])),
	];
}

/// How many of the entries each node shows, sublevels included. `placed`:
/// the nodes each entry lies in; one in several of a branch counts once.
export function countIn(nodes: Node[], placed: Iterable<string[]>) {
	const lines = new Map<string, string[]>();
	const walk = (level: Branch[], above: string[]) => {
		for (const { id, children } of level) {
			const line = [...above, id];
			lines.set(id, line);
			walk(children, line);
		}
	};
	walk(toTree(nodes), []);
	const counts = new Map<string, number>();
	for (const ids of placed)
		for (const id of new Set(ids.flatMap((i) => lines.get(i) ?? [])))
			counts.set(id, (counts.get(id) ?? 0) + 1);
	return counts;
}

/// The folder of each entry, per vault, for `countIn`; none at the top level.
export function placesPerVault(
	entries: Iterable<{ id: string; vaultId: string }>,
	places: ReadonlyMap<string, { folderId: string | null }>
) {
	const placed = new Map<string, string[][]>();
	for (const { id, vaultId } of entries) {
		const folderId = places.get(id)?.folderId;
		const list = placed.get(vaultId) ?? [];
		list.push(folderId ? [folderId] : []);
		placed.set(vaultId, list);
	}
	return placed;
}
