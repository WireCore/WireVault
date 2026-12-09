import type { LocationQuery } from 'vue-router';

/// The page to come back to after unlock or key setup (`?to=`). Only local
/// paths: the value comes from the address bar.
export function returnTo(query: LocationQuery) {
	const to = query.to;
	return typeof to === 'string' && /^\/(?!\/)/.test(to) ? to : undefined;
}
