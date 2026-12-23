import { getDomain } from 'tldts';
import type { FieldJs, ItemJs, SectionJs } from '@wirevault/core-wasm';

/// Duplicate items, found and merged in the client only: the values never
/// leave it (docs/CLIENT.md "Duplicates and bulk actions").

export type DuplicateReason = 'login' | 'password';
export type DuplicateGroup = {
	vaultId: string;
	// In the order of the input.
	ids: string[];
	reasons: DuplicateReason[];
};
type Entry = { id: string; vaultId: string; item: ItemJs };

const fieldsOf = (item: ItemJs) => item.sections.flatMap((s) => s.fields);
const text = (f?: FieldJs) => (typeof f?.value === 'string' ? f.value : '');

/// The registrable domain of a `url` field (private suffixes count, as in
/// matching), or its host where there is none (an IP, a single name); a
/// value without a scheme is read as `https://`. Null for a `regex` field
/// or no URL.
export function domainOf(field: FieldJs): string | null {
	const value = text(field).trim();
	if (field.type !== 'url' || field.match === 'regex' || !value) return null;
	try {
		const host = new URL(
			/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`
		).hostname
			.toLowerCase()
			.replace(/\.$/, '');
		return host
			? (getDomain(host, { allowPrivateDomains: true }) ?? host)
			: null;
	} catch {
		return null;
	}
}

/// Groups of duplicates among `entries`: items of the same vault with the
/// same user name (trimmed, any case) on the same domain, or with the same
/// password. A chain counts: a matches b, b matches c, all three are one
/// group. Linear in the number of fields (hash maps and a union-find).
/// Only compared in memory: the maps hold values and go with the call.
export function findDuplicates(entries: Iterable<Entry>): DuplicateGroup[] {
	type Node = {
		entry: Entry;
		up: Node | null;
		reasons: Set<DuplicateReason>;
	};
	const nodes: Node[] = [...entries].map((entry) => ({
		entry,
		up: null,
		reasons: new Set(),
	}));
	// Path halving: no recursion, however long a chain gets.
	const root = (n: Node) => {
		while (n.up) n = n.up = n.up.up ?? n.up;
		return n;
	};
	const first = new Map<string, Node>();
	for (const node of nodes) {
		const { vaultId, item } = node.entry;
		const fields = fieldsOf(item);
		const user = text(
			fields.find((f) => f.role === 'username' && text(f).trim())
		)
			.trim()
			.toLowerCase();
		const password = text(
			fields.find((f) => f.role === 'password' && text(f))
		);
		const keys: [DuplicateReason, string][] = [];
		if (user)
			for (const domain of new Set(fields.map(domainOf)))
				if (domain) keys.push(['login', `${domain}\0${user}`]);
		if (password) keys.push(['password', password]);
		for (const [reason, key] of keys) {
			const full = `${vaultId}\0${reason}\0${key}`;
			const other = first.get(full);
			if (!other) {
				first.set(full, node);
				continue;
			}
			node.reasons.add(reason);
			other.reasons.add(reason);
			const [a, b] = [root(node), root(other)];
			if (a !== b) a.up = b;
		}
	}
	// In input order: a group comes where its first member is.
	const groups = new Map<Node, Node[]>();
	for (const node of nodes) {
		if (!node.reasons.size) continue;
		const r = root(node);
		const members = groups.get(r);
		if (members) members.push(node);
		else groups.set(r, [node]);
	}
	return [...groups.values()].map((members) => {
		const all = new Set(members.flatMap((n) => [...n.reasons]));
		return {
			vaultId: members[0].entry.vaultId,
			ids: members.map((n) => n.entry.id),
			reasons: (['login', 'password'] as const).filter((r) => all.has(r)),
		};
	});
}

/// What a merge did with a field of `others[from]`: `filled` an empty field
/// of the keeper, `added` a field (or URL) the keeper lacked, or `kept` a
/// value that differs from the keeper's in a section of its own.
export type MergeChange = {
	kind: 'added' | 'filled' | 'kept';
	label: string;
	from: number;
};

const isEmpty = (value: unknown): boolean =>
	value === undefined ||
	value === null ||
	value === '' ||
	(typeof value === 'object' &&
		!Array.isArray(value) &&
		Object.values(value).every(isEmpty));
const same = (a: FieldJs, b: FieldJs) =>
	a.type === b.type && JSON.stringify(a.value) === JSON.stringify(b.value);

/// The keeper with everything of `others` it lacks, never losing a value:
/// a field the keeper has empty is filled, a field it lacks (a missing URL,
/// TOTP, passkey, custom field, an unknown type) is added, a value the
/// keeper has the same somewhere is skipped, and a value that differs from
/// the keeper's stays in a new section per other item (`sectionLabel` with
/// its title), without its role. Copied fields carry their label (`labelOf`), since the
/// keeper's template would not name them; ids stay unique (`newId`). Item
/// limits (fields, size) are the core's to check when it is saved.
export function mergeDuplicates(
	keeper: ItemJs,
	others: ItemJs[],
	opts: {
		newId: () => string;
		labelOf: (item: ItemJs, field: FieldJs) => string;
		sectionLabel: (title: string) => string;
	}
) {
	const item = JSON.parse(JSON.stringify(keeper)) as ItemJs;
	const changes: MergeChange[] = [];
	const used = new Set([
		...item.sections.map((s) => s.id),
		...fieldsOf(item).map((f) => f.id),
	]);
	const freeId = (id: string) => {
		const next = used.has(id) ? opts.newId() : id;
		used.add(next);
		return next;
	};
	others.forEach((other, from) => {
		let extra: SectionJs | undefined;
		// The keeper's section `id`, or a new one like `like` (a copy of
		// the other item's section, or the section for differing values).
		const sectionFor = (like: SectionJs) => {
			let s = item.sections.find((x) => x.id === like.id);
			if (!s)
				item.sections.push(
					(s = { ...like, id: freeId(like.id), fields: [] })
				);
			return s;
		};
		for (const section of other.sections)
			for (const f of section.fields) {
				if (isEmpty(f.value) || fieldsOf(item).some((g) => same(g, f)))
					continue;
				const label = opts.labelOf(other, f);
				const copy = (into: SectionJs, kind: MergeChange['kind']) => {
					// A role only if the keeper has no field of it yet: autofill,
					// the health report and the next scan must not take a kept
					// copy for the live user name or password.
					const role =
						kind !== 'kept' &&
						!fieldsOf(item).some((g) => g.role && g.role === f.role)
							? f.role
							: null;
					into.fields.push(
						JSON.parse(
							JSON.stringify({
								...f,
								id: freeId(f.id),
								label,
								role,
							})
						) as FieldJs
					);
					changes.push({ kind, label, from });
				};
				const mine = fieldsOf(item).find((g) => g.id === f.id);
				if (mine && mine.type === f.type && isEmpty(mine.value)) {
					mine.value = JSON.parse(JSON.stringify(f.value)) as unknown;
					changes.push({ kind: 'filled', label, from });
				} else if (f.type === 'url') {
					// Next to the keeper's URLs.
					const at =
						item.sections.find((s) =>
							s.fields.some((g) => g.type === 'url')
						) ?? sectionFor(section);
					copy(at, 'added');
				} else if (!mine) {
					copy(sectionFor(section), 'added');
				} else {
					extra ??= sectionFor({
						id: opts.newId(),
						label: opts.sectionLabel(other.title),
						fields: [],
					});
					copy(extra, 'kept');
				}
			}
	});
	return { item, changes };
}
