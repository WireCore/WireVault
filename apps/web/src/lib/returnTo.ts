import type { LocationQuery } from 'vue-router';

/// The page to come back to after unlock or key setup (`?to=`). Only local
/// paths: the value comes from the address bar. No `//` or `/\` (browsers
/// read both as another host) and no control characters.
export function returnTo(query: LocationQuery) {
	const to = query.to;
	// eslint-disable-next-line no-control-regex
	return typeof to === 'string' && /^\/(?![\\/])[^\u0000-\u001f]*$/.test(to)
		? to
		: undefined;
}
