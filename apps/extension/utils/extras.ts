import { getDomain } from 'tldts';
import {
	isHttpDowngrade,
	pairingCode,
	unwrapExtensionUnlock,
	urlMatches,
	type MatchMode,
} from '@wirevault/core-wasm';
// The one place where the extension moves a secret key out of WASM and back
// in: the popup unlocks (Argon2id in its worker) and exports the account
// key into `storage.session` (utils/unlocked.ts); the background, and the
// popup when it opens again, import it from there.
// eslint-disable-next-line no-restricted-syntax
import { unsafeExportKey, unsafeKeyHandle } from '@wirevault/core-wasm';

/// The extension's own requests to the crypto backend, beside the client's.
export const extras = {
	exportKey: unsafeExportKey,
	importKey: unsafeKeyHandle,
	// Registrable domains from the Public Suffix List, private ones too:
	// `a.github.io` and `b.github.io` are different sites.
	urlMatches: (value: string, mode: MatchMode, pageUrl: string) =>
		urlMatches(value, mode, pageUrl, (host) =>
			getDomain(host, { allowPrivateDomains: true })
		),
	isHttpDowngrade,
	// Pairing with and unlocking through the desktop app (utils/desktop.ts).
	pairingCode,
	unwrapExtensionUnlock,
};
