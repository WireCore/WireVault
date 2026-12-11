/// The browser extension's sessions (`POST /api/v1/extension/sessions`) are
/// told apart by this start of their user agent.
export const EXTENSION_AGENT = 'WireVault extension';

export const isExtensionSession = (session?: { userAgent?: string | null }) =>
	session?.userAgent?.startsWith(EXTENSION_AGENT) ?? false;
