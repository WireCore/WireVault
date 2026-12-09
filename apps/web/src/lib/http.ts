import { ApiError } from './errors';

let onUnauthenticated: () => void = () => {};

/// Registers what happens on any 401: the app resets the session, locks the
/// vault and goes to /login.
export function setUnauthenticatedHandler(handler: () => void) {
	onUnauthenticated = handler;
}

/// JSON call to the API. `ifMatch` becomes `If-Match: "<revision>"`. Returns
/// the parsed body (`undefined` without one) or throws `ApiError`.
export async function apiFetch<T>(
	path: string,
	init: Omit<RequestInit, 'body'> & { ifMatch?: number; body?: unknown } = {}
): Promise<T> {
	const { ifMatch, body, ...rest } = init;
	const headers: Record<string, string> = {};
	if (body !== undefined) headers['content-type'] = 'application/json';
	if (ifMatch !== undefined) headers['if-match'] = `"${ifMatch}"`;
	const response = await fetch(path, {
		...rest,
		headers,
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok) {
		const reply = (await response.json().catch(() => null)) as {
			code?: string;
		} | null;
		if (response.status === 401) onUnauthenticated();
		throw new ApiError(reply?.code, response.status, reply);
	}
	// 204 and some 201 answers have no body.
	const text = await response.text();
	return (text ? JSON.parse(text) : undefined) as T;
}
