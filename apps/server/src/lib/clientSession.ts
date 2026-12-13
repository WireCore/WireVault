/// The sessions of WireVault's own clients are told apart by this start of
/// their user agent: the browser extension's (`POST
/// /api/v1/extension/sessions`) and the desktop app's (`POST
/// /api/v1/desktop/sessions`). The client's `isExtensionAgent` and
/// `isDesktopAgent` (`packages/client/src/lib/sessionApi.ts`) check the same
/// starts; a test there keeps them equal.
export const EXTENSION_AGENT = 'WireVault extension';
export const DESKTOP_AGENT = 'WireVault desktop';

export type ClientKind = 'extension' | 'desktop';

export const clientAgent = (kind: ClientKind) =>
	kind === 'desktop' ? DESKTOP_AGENT : EXTENSION_AGENT;

/// An extension or desktop session: opened, not signed in, so never fresh;
/// bearer on /api/v1 only; may end itself without a proof.
export const isClientSession = (session?: { userAgent?: string | null }) =>
	[EXTENSION_AGENT, DESKTOP_AGENT].some(
		(agent) => session?.userAgent?.startsWith(agent) ?? false
	);
