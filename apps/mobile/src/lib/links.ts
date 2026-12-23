/// What a link into the app may do. On the connect route only the web app's
/// redirect counts: exactly `code` and `state`. Anything else there (an
/// address to prefill, other parameters) is dropped, so a link from
/// elsewhere can never set up a server; other routes pass as they are (the
/// Gate decides where the app may go).
export type Link =
	| { kind: 'redirect'; code: string; state: string }
	| { kind: 'connect' }
	| { kind: 'other' };

export function readLink(path: string): Link {
	let url: URL;
	try {
		url = new URL(path, 'wirevault://app/');
	} catch {
		return { kind: 'other' };
	}
	// `wirevault://connect…` has the route as its host, `/connect` and
	// `wirevault:///connect` as the path.
	const host = url.host === 'app' ? '' : url.host;
	const route = `/${host}${url.pathname}`
		.replace(/\/+/g, '/')
		.replace(/\/$/, '');
	if (route !== '/connect') return { kind: 'other' };
	const keys = [...url.searchParams.keys()].sort();
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	if (keys.join() === 'code,state' && code && state)
		return { kind: 'redirect', code, state };
	return { kind: 'connect' };
}
