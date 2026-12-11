import type { FieldJs, ItemJs } from '@wirevault/core-wasm';
import type { DataScope } from '../../stores/data';
import type {
	DecryptedItem,
	Folder,
	Meta,
	OrgMeta,
	VaultInfo,
} from '../../stores/items';

export type Filter =
	| { kind: 'all' | 'favorites' | 'trash' }
	| { kind: 'type' | 'folder' | 'tag' | 'vault'; value: string }
	| { kind: 'collection'; scope: DataScope; id: string };
export type Sort = 'name' | 'modified' | 'created' | 'lastUsed';

/// The roles only show what the server allows: it checks them again. A
/// vault WireCloud suspended is read-only.
export const canWrite = (vaults: VaultInfo[], vaultId: string) => {
	const vault = vaults.find((v) => v.id === vaultId);
	return ['write', 'manage'].includes(vault?.role ?? '') && !vault?.suspended;
};

/// The vault to write to: `preferred` if it allows writing, else the first
/// private one that does, else any.
export const targetVault = (vaults: VaultInfo[], preferred?: string) => {
	const ok = vaults.filter((v) => canWrite(vaults, v.id));
	return (
		ok.find((v) => v.id === preferred) ??
		ok.find((v) => !v.orgId) ??
		ok[0]
	)?.id;
};

export const NO_META: Meta = {
	folderId: null,
	tags: [],
	favorite: false,
	lastUsedAt: null,
	collections: [],
};

/// Lowercase, no diacritics: "Café" and "cafe" meet.
export const fold = (text: string) =>
	text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const fieldsOf = (item: ItemJs) => item.sections.flatMap((s) => s.fields);
const str = (field?: FieldJs) =>
	typeof field?.value === 'string' ? field.value : '';
const byId = (item: ItemJs, id: string) =>
	fieldsOf(item).find((f) => f.id === id);

/// The creation time, which a UUIDv7 carries in its first 48 bits.
export const createdAt = (id: string) =>
	parseInt(id.replaceAll('-', '').slice(0, 12), 16) || 0;

/// The line under the title, per type.
export function subtitle(item: ItemJs): string {
	switch (item.type) {
		case 'login': {
			const user = str(
				fieldsOf(item).find((f) => f.role === 'username') ??
					byId(item, 'username')
			);
			if (user) return user;
			try {
				return new URL(str(byId(item, 'url'))).host;
			} catch {
				return '';
			}
		}
		case 'card': {
			const number = str(byId(item, 'number')).replace(/\s/g, '');
			return number ? `•••• ${number.slice(-4)}` : '';
		}
		case 'identity':
			return [str(byId(item, 'firstName')), str(byId(item, 'lastName'))]
				.filter(Boolean)
				.join(' ');
		case 'sshKey': {
			const key = byId(item, 'key')?.value as
				{ fingerprint?: string } | undefined;
			const print = key?.fingerprint ?? '';
			return print.length > 24 ? `${print.slice(0, 24)}…` : print;
		}
		case 'apiCredential':
			return str(byId(item, 'url'));
		case 'note':
			return str(byId(item, 'notes')).split('\n')[0];
		default:
			return '';
	}
}

/// What the search looks at: never a `concealed` value.
function haystack(entry: DecryptedItem, meta: Meta, folders: Folder[]) {
	const folder = folders.find((f) => f.id === meta.folderId)?.name ?? '';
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

export function visible(
	all: Iterable<DecryptedItem>,
	metas: Map<string, Meta>,
	folders: Folder[],
	filter: Filter,
	query: string,
	sort: Sort,
	orgMetas = new Map<string, OrgMeta>()
) {
	const meta = (e: DecryptedItem) => metas.get(e.id) ?? NO_META;
	const subtree =
		filter.kind === 'folder' ? withSubfolders(filter.value, folders) : null;
	const needle = fold(query.trim());
	const list = [...all].filter((e) => {
		if (filter.kind === 'trash') return e.deletedAt !== null;
		if (e.deletedAt) return false;
		if (filter.kind === 'vault' && e.vaultId !== filter.value) return false;
		const m = meta(e);
		if (filter.kind === 'favorites' && !m.favorite) return false;
		if (filter.kind === 'type' && e.item.type !== filter.value)
			return false;
		if (filter.kind === 'tag' && !m.tags.includes(filter.value))
			return false;
		if (subtree && !(m.folderId && subtree.has(m.folderId))) return false;
		// Only items of the store: a collection has no items of its own (D31).
		if (
			filter.kind === 'collection' &&
			!(
				filter.scope.kind === 'user'
					? m.collections
					: (orgMetas.get(e.id)?.collections ?? [])
			).includes(filter.id)
		)
			return false;
		return !needle || haystack(e, m, folders).includes(needle);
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

/// Folders as `Parent / Child` options, skipping `skip` and its subfolders.
export function folderOptions(folders: Folder[], skip?: string) {
	const out = new Set(skip ? withSubfolders(skip, folders) : []);
	// A cycle in the data (the server check is not atomic) ends at the repeat.
	const path = (f: Folder, seen = new Set<string>()): string => {
		seen.add(f.id);
		const parent = folders.find((p) => p.id === f.parentId);
		return parent && !seen.has(parent.id)
			? `${path(parent, seen)} / ${f.name}`
			: f.name;
	};
	return folders
		.filter((f) => !out.has(f.id))
		.map((f) => ({ value: f.id, label: path(f) }))
		.sort((a, b) => a.label.localeCompare(b.label));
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
