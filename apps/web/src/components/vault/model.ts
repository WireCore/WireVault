import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import type { DataScope } from '@wirevault/client/stores/data';
import { fieldsOf, fold, str, subtitle } from '@wirevault/ui/itemText';
import {
	subtree,
	toTree,
	type Branch,
	type Node,
} from '@wirevault/client/lib/tree';
import { canWrite } from '@wirevault/client/model';
import type {
	DecryptedItem,
	Meta,
	OrgMeta,
	SharedInfo,
	VaultInfo,
} from '@wirevault/client/stores/items';

export type Filter =
	| { kind: 'all' | 'favorites' | 'trash' | 'shared' }
	| { kind: 'org' | 'tag' | 'vault'; value: string }
	| { kind: 'folder'; vaultId: string; value: string }
	| { kind: 'collection'; scope: DataScope; id: string };
export type Sort = 'name' | 'modified' | 'created' | 'lastUsed';

export { canWrite, targetVault } from '@wirevault/client/model';
export { fold, subtitle };

/// Writing an item: through its vault, or through a `write` item grant.
export const canEditItem = (
	store: { vaults: VaultInfo[]; shared: Map<string, SharedInfo> },
	entry: Pick<DecryptedItem, 'id' | 'vaultId'>
) =>
	store.shared.get(entry.id)?.role === 'write' ||
	canWrite(store.vaults, entry.vaultId);

export const NO_META: Meta = {
	folderId: null,
	tags: [],
	favorite: false,
	lastUsedAt: null,
	collections: [],
};

/// The creation time, which a UUIDv7 carries in its first 48 bits.
export const createdAt = (id: string) =>
	parseInt(id.replaceAll('-', '').slice(0, 12), 16) || 0;

/// What the search looks at: never a `concealed` value.
function haystack(entry: DecryptedItem, meta: Meta, folder = '') {
	return fold(
		[
			entry.item.title,
			...fieldsOf(entry.item)
				.filter((f) => ['text', 'url', 'email'].includes(f.type))
				.map((f) => str(f)),
			...meta.tags,
			folder,
		].join('\n')
	);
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

export function visible(
	all: Iterable<DecryptedItem>,
	metas: Map<string, Meta>,
	// The collections of the filter's scope.
	collections: Node[],
	filter: Filter,
	query: string,
	sort: Sort,
	orgMetas = new Map<string, OrgMeta>(),
	shared = new Map<string, SharedInfo>(),
	vaults: VaultInfo[] = [],
	// Only items of this type; empty: every type.
	type = ''
) {
	const meta = (e: DecryptedItem) => metas.get(e.id) ?? NO_META;
	const within =
		filter.kind === 'folder'
			? subtree(
					filter.value,
					vaults.find((v) => v.id === filter.vaultId)?.folders ?? []
				)
			: filter.kind === 'collection'
				? subtree(filter.id, collections)
				: new Set<string>();
	const orgVaults =
		filter.kind === 'org'
			? new Set(
					vaults
						.filter((v) => v.orgId === filter.value)
						.map((v) => v.id)
				)
			: null;
	const needle = fold(query.trim());
	// Two vaults can hold the same folder id.
	const folderNames = new Map(
		needle
			? vaults.flatMap((v) =>
					v.folders.map((f) => [`${v.id}/${f.id}`, f.name] as const)
				)
			: []
	);
	const list = [...all].filter((e) => {
		if (type && e.item.type !== type) return false;
		if (filter.kind === 'trash') return e.deletedAt !== null;
		if (e.deletedAt) return false;
		if (filter.kind === 'vault' && e.vaultId !== filter.value) return false;
		if (orgVaults && !orgVaults.has(e.vaultId)) return false;
		if (filter.kind === 'shared' && !shared.has(e.id)) return false;
		const m = meta(e);
		if (filter.kind === 'favorites' && !m.favorite) return false;
		if (filter.kind === 'tag' && !m.tags.includes(filter.value))
			return false;
		const place = orgMetas.get(e.id)?.folderId;
		if (
			filter.kind === 'folder' &&
			!(e.vaultId === filter.vaultId && place && within.has(place))
		)
			return false;
		// Only items of the store: a collection has no items of its own (D31).
		if (
			filter.kind === 'collection' &&
			!(
				filter.scope.kind === 'user'
					? m.collections
					: (orgMetas.get(e.id)?.collections ?? [])
			).some((id) => within.has(id))
		)
			return false;
		return (
			!needle ||
			haystack(e, m, folderNames.get(`${e.vaultId}/${place}`)).includes(
				needle
			)
		);
	});
	const time = (e: DecryptedItem) =>
		Date.parse(
			sort === 'lastUsed' ? (meta(e).lastUsedAt ?? '') : e.updatedAt
		) || 0;
	return list.sort((a, b) =>
		sort === 'name'
			? a.item.title.localeCompare(b.item.title)
			: sort === 'created'
				? createdAt(b.id) - createdAt(a.id)
				: time(b) - time(a)
	);
}

export type DiffPart = 'value' | 'label' | 'type' | 'section';
export type FieldDiff = {
	id: string;
	kind: 'same' | 'changed' | 'added' | 'removed';
	// What differs in a `changed` field.
	parts: DiffPart[];
	// The field as the version has it, and as the item has it now.
	version?: FieldJs;
	current?: FieldJs;
};

/// Every field of an older `version` against the `current` item, per field
/// id: `added` is only in the version, `removed` only in the current item.
/// A field is `changed` if its value, label, type or section differs. The
/// title counts as a field with the id `title`.
export function diffItems(version: ItemJs, current: ItemJs): FieldDiff[] {
	const index = (item: ItemJs) =>
		new Map<string, { field: FieldJs; section: string }>([
			[
				'title',
				{
					field: {
						id: 'title',
						type: 'text',
						role: null,
						label: null,
						value: item.title,
					},
					section: '',
				},
			],
			...item.sections.flatMap((s) =>
				s.fields.map(
					(field) =>
						[
							field.id,
							{ field, section: `${s.id}\0${s.label ?? ''}` },
						] as const
				)
			),
		]);
	const mine = index(version);
	const theirs = index(current);
	const json = (v: unknown) => JSON.stringify(v ?? null);
	const diffs: FieldDiff[] = [];
	for (const [id, v] of mine) {
		const c = theirs.get(id);
		if (!c) {
			diffs.push({ id, kind: 'added', parts: [], version: v.field });
			continue;
		}
		const parts: DiffPart[] = [
			...(json(v.field.value) !== json(c.field.value)
				? (['value'] as const)
				: []),
			...((v.field.label ?? null) !== (c.field.label ?? null)
				? (['label'] as const)
				: []),
			...(v.field.type !== c.field.type ? (['type'] as const) : []),
			...(v.section !== c.section ? (['section'] as const) : []),
		];
		diffs.push({
			id,
			kind: parts.length ? 'changed' : 'same',
			parts,
			version: v.field,
			current: c.field,
		});
	}
	for (const [id, c] of theirs)
		if (!mine.has(id))
			diffs.push({ id, kind: 'removed', parts: [], current: c.field });
	return diffs;
}
