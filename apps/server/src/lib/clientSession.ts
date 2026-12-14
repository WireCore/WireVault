/// The sessions of WireVault's own clients are told apart by this start of
/// their user agent: the browser extension's (`POST
/// /api/v1/extension/sessions`), the desktop app's and the CLI's (`POST
/// /api/v1/desktop/sessions`). The client's `isExtensionAgent`,
/// `isDesktopAgent` and `isCliAgent` (`packages/client/src/lib/sessionApi.ts`)
/// check the same starts; a test there keeps them equal.
export const EXTENSION_AGENT = 'WireVault extension';
export const DESKTOP_AGENT = 'WireVault desktop';
export const CLI_AGENT = 'WireVault CLI';

export type ClientKind = 'extension' | 'desktop' | 'cli';

export function clientAgent(kind: ClientKind) {
	switch (kind) {
		case 'cli':
			return CLI_AGENT;
		case 'desktop':
			return DESKTOP_AGENT;
		default:
			return EXTENSION_AGENT;
	}
}

/// An extension, desktop or CLI session: opened, not signed in, so never
/// fresh; bearer on /api/v1 only; may end itself without a proof.
export const isClientSession = (session?: { userAgent?: string | null }) =>
	[EXTENSION_AGENT, DESKTOP_AGENT, CLI_AGENT].some(
		(agent) => session?.userAgent?.startsWith(agent) ?? false
	);
