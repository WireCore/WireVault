import { ApiError } from './errors';

/// How requests sign in: the session cookie (the web app, same origin) or a
/// bearer token (the extension, against the server the user entered).
export type ClientAuth =
	{ kind: 'cookie' } | { kind: 'bearer'; token: () => string | null };

let baseUrl = '';
let auth: ClientAuth = { kind: 'cookie' };

/// Sets where the API is (origin without a trailing slash, '' for the same
/// origin) and how requests sign in.
export function setTransport(url: string, kind: ClientAuth) {
	baseUrl = url;
	auth = kind;
}

let fetcher: typeof fetch | undefined;

/// The host's own `fetch` for every API call (the extension's offline
/// cache); `undefined`: the global one.
export function setFetch(host: typeof fetch | undefined) {
	fetcher = host;
}

/// The full URL of an API path.
export const apiUrl = (path: string) => baseUrl + path;

let onUnauthenticated: () => void = () => {};

/// Registers what happens on any 401: the app resets the session, locks the
/// vault and goes to /login.
export function setUnauthenticatedHandler(handler: () => void) {
	onUnauthenticated = handler;
}

let onTwoFactorRequired: () => void = () => {};

/// Registers what happens on any 403 A-2FA (the instance requires 2FA and the
/// account has none): the app goes to the 2FA setup.
export function setTwoFactorRequiredHandler(handler: () => void) {
	onTwoFactorRequired = handler;
}

/// JSON call to the API. `ifMatch` becomes `If-Match: "<revision>"`. Returns
/// the parsed body (`undefined` without one) or throws `ApiError`.
export async function apiFetch<T>(
	path: string,
	init: Omit<RequestInit, 'body'> & {
		ifMatch?: number;
		body?: unknown;
		// The answer is plain text, not JSON.
		raw?: boolean;
	} = {}
): Promise<T> {
	const { ifMatch, body, raw, ...rest } = init;
	const headers: Record<string, string> = {};
	if (body !== undefined) headers['content-type'] = 'application/json';
	if (ifMatch !== undefined) headers['if-match'] = `"${ifMatch}"`;
	const token = auth.kind === 'bearer' ? auth.token() : null;
	if (token) headers.authorization = `Bearer ${token}`;
	const response = await (fetcher ?? fetch)(apiUrl(path), {
		...rest,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok) await refused(response);
	// 204 and some 201 answers have no body.
	const text = await response.text();
	if (raw) return text as T;
	return (text ? JSON.parse(text) : undefined) as T;
}

/// A call with a body or an answer that is a file (attachments): as
/// `apiFetch`, but the body goes as it is and the answer comes back
/// unread. A `Blob` body gets its `Content-Length` from the browser.
export async function apiStream(
	path: string,
	init: {
		method?: string;
		headers?: Record<string, string>;
		body?: Blob;
		signal?: AbortSignal;
	} = {}
): Promise<Response> {
	const headers = { ...init.headers };
	const token = auth.kind === 'bearer' ? auth.token() : null;
	if (token) headers.authorization = `Bearer ${token}`;
	const response = await (fetcher ?? fetch)(apiUrl(path), {
		...init,
		headers,
	});
	if (!response.ok) await refused(response);
	return response;
}

async function refused(response: Response): Promise<never> {
	const reply = (await response.json().catch(() => null)) as {
		code?: string;
	} | null;
	if (response.status === 401) onUnauthenticated();
	if (response.status === 403 && reply?.code === 'A-2FA')
		onTwoFactorRequired();
	throw new ApiError(
		reply?.code,
		response.status,
		reply,
		Number(response.headers.get('retry-after')) || undefined
	);
}
