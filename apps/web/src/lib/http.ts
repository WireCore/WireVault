import { ApiError } from './errors';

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
		if (response.status === 403 && reply?.code === 'A-2FA')
			onTwoFactorRequired();
		throw new ApiError(
			reply?.code,
			response.status,
			reply,
			Number(response.headers.get('retry-after')) || undefined
		);
	}
	// 204 and some 201 answers have no body.
	const text = await response.text();
	if (raw) return text as T;
	return (text ? JSON.parse(text) : undefined) as T;
}
