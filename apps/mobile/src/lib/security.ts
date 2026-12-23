import type { Expiring } from '@wirevault/client/lib/health';
import type { HealthResults } from '@wirevault/client/stores/health';
import type { DecryptedItem, VaultInfo } from '@wirevault/client/stores/items';
import { formatDay } from './itemView';

// M-Sicherheit: the vault health of `packages/client` as the board's
// sections. Only sections with entries; rows by title.

export type SectionKey =
	| 'leaked'
	| 'exposed'
	| 'weak'
	| 'reused'
	| 'expiring'
	| 'stale'
	| 'twoFactor';

export type Detail =
	| { key: 'breach' | 'breaches'; count: number }
	| { key: 'exposed' | 'expiresOn' | 'expired'; date: string }
	| null;

export type Report = {
	counts: { leaked: number; weak: number; reused: number };
	sections: { key: SectionKey; rows: { id: string; detail: Detail }[] }[];
};

type Input = {
	results: HealthResults | null;
	exposed: { vaultId: string; itemIds: string[] }[];
	stale: string[];
	items: Map<string, DecryptedItem>;
	vaults: VaultInfo[];
	locale: string;
};

/// The items with a leaked value and their highest breach count.
export function leakedItems(results: HealthResults | null) {
	const counts = new Map<string, number>();
	for (const l of results?.leaked ?? [])
		counts.set(l.itemId, Math.max(counts.get(l.itemId) ?? 0, l.count));
	return counts;
}

export function securityReport({
	results,
	exposed,
	stale,
	items,
	vaults,
	locale,
}: Input): Report {
	const title = (id: string) => items.get(id)?.item.title ?? '';
	const rows = (ids: Iterable<string>, detail: (id: string) => Detail) =>
		[...new Set(ids)]
			.filter((id) => items.has(id))
			.sort((a, b) => title(a).localeCompare(title(b)))
			.map((id) => ({ id, detail: detail(id) }));

	const leaked = leakedItems(results);
	const exposedAt = new Map(
		exposed.flatMap((g) => {
			const at = vaults.find((v) => v.id === g.vaultId)?.exposedAt;
			return g.itemIds.map((id) => [id, at ?? ''] as const);
		})
	);
	const expiring = new Map<string, Expiring>();
	for (const x of results?.expiring ?? [])
		if (!expiring.has(x.itemId)) expiring.set(x.itemId, x);
	const reused = (results?.reused ?? []).flat();

	const sections: Report['sections'] = [
		{
			key: 'leaked',
			rows: rows(leaked.keys(), (id) => {
				const count = leaked.get(id)!;
				return { key: count === 1 ? 'breach' : 'breaches', count };
			}),
		},
		{
			key: 'exposed',
			rows: rows(exposedAt.keys(), (id) => ({
				key: 'exposed',
				date: formatDay(exposedAt.get(id)!, locale),
			})),
		},
		{ key: 'weak', rows: rows(results?.weak ?? [], () => null) },
		{ key: 'reused', rows: rows(reused, () => null) },
		{
			key: 'expiring',
			rows: rows(expiring.keys(), (id) => {
				// The date as the web app's report shows it.
				const x = expiring.get(id)!;
				return {
					key: x.expired ? 'expired' : 'expiresOn',
					date: formatDay(new Date(x.at).toISOString(), locale),
				};
			}),
		},
		{ key: 'stale', rows: rows(stale, () => null) },
		{ key: 'twoFactor', rows: rows(results?.twoFactor ?? [], () => null) },
	];
	return {
		counts: {
			leaked: leaked.size,
			weak: new Set(results?.weak).size,
			reused: new Set(reused).size,
		},
		sections: sections.filter((s) => s.rows.length),
	};
}
