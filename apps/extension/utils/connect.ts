/// The hand-over of the extension's session token from the web app's page
/// `/connect-extension` (global constraints, "Übergabe des Tokens").

export type ConnectMessage = {
	type: 'wirevault:connect';
	token: string;
	sessionId: string;
	userId: string;
	server: string;
	// The account, for the popup (an older server sends neither).
	name?: string;
	email?: string;
};
/// The page asks first whether the extension waits for a connect, and
/// creates the session only on `wirevault:ready`.
export type HelloMessage = { type: 'wirevault:hello' };

const ANSWERS = {
	'wirevault:hello': 'wirevault:ready',
	'wirevault:connect': 'wirevault:connected',
} as const;

/// The server's origin from what the user typed (`https://` if no scheme is
/// given), or null. Plain http only on this machine: the web app needs a
/// secure context anyway.
export function serverOrigin(input: string): string | null {
	const text = input.trim();
	let url: URL;
	try {
		url = new URL(
			/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
		);
	} catch {
		return null;
	}
	if (url.username || url.password) return null;
	if (url.protocol === 'https:') return url.origin;
	return url.protocol === 'http:' &&
		['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
		? url.origin
		: null;
}

/// The match pattern of the server's host. Patterns cannot name a port, so
/// the connect script runs on every port of the host; `acceptConnect` checks
/// the exact origin.
export function hostPattern(origin: string) {
	const url = new URL(origin);
	return `${url.protocol}//${url.hostname}/*`;
}

/// Content script: a pre-filter only. Takes the page's own message (this
/// origin, this window), passes it to the background and, if the background
/// keeps it, answers the page on its own origin.
export function relayConnect(
	event: MessageEvent,
	send: (message: ConnectMessage | HelloMessage) => Promise<boolean>
) {
	if (event.origin !== window.location.origin || event.source !== window)
		return;
	const data = event.data as Partial<ConnectMessage | HelloMessage> | null;
	let message: ConnectMessage | HelloMessage;
	if (data?.type === 'wirevault:hello') message = { type: data.type };
	else if (data?.type === 'wirevault:connect') {
		const { type, token, sessionId, userId, server, name, email } = data;
		message = {
			type,
			token,
			sessionId,
			userId,
			server,
			name,
			email,
		} as ConnectMessage;
	} else return;
	void send(message).then((kept) => {
		if (kept)
			window.postMessage(
				{ type: ANSWERS[message.type] },
				window.location.origin
			);
	});
}

/// Background: the token, session id and user id (and the account's name
/// and e-mail, where they are text) if the message comes from the pending
/// server origin in full (scheme, host and port), as the browser reports the
/// sender and as the message says; null otherwise.
export function acceptConnect(
	message: unknown,
	senderOrigin: string | undefined,
	server: string | null
): {
	token: string;
	sessionId: string;
	userId: string;
	name?: string;
	email?: string;
} | null {
	const data = message as Partial<ConnectMessage> | null;
	if (
		!server ||
		senderOrigin !== server ||
		data?.type !== 'wirevault:connect' ||
		data.server !== server ||
		typeof data.token !== 'string' ||
		typeof data.sessionId !== 'string' ||
		typeof data.userId !== 'string' ||
		!data.token ||
		!data.sessionId ||
		!data.userId
	)
		return null;
	return {
		token: data.token,
		sessionId: data.sessionId,
		userId: data.userId,
		...(typeof data.name === 'string' && { name: data.name }),
		...(typeof data.email === 'string' && { email: data.email }),
	};
}
