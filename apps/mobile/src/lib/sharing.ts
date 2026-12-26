import type { Candidate } from '@wirevault/client/lib/shareRules';

// The share rules themselves (who may share, with whom) are the web app's
// too: @wirevault/client/lib/shareRules.

/// Candidates whose name or address contains `query` (any case).
export const matching = (list: Candidate[], query: string) => {
	const q = query.trim().toLowerCase();
	return q
		? list.filter((c) =>
				`${c.name} ${c.email ?? ''}`.toLowerCase().includes(q)
			)
		: [];
};
