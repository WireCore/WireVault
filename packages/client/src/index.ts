import { setCryptoBackend, type CryptoBackend } from './crypto/cryptoApi';
import { setTranslate } from './i18n';
import { setAuthClient, type AuthClient } from './lib/authClient';
import {
	setTransport,
	setTwoFactorRequiredHandler,
	setUnauthenticatedHandler,
	type ClientAuth,
} from './lib/http';

export type { AuthClient, ClientAuth, CryptoBackend };

/// What the host app (web app, extension) gives the client at startup.
export type ClientConfig = {
	// The server's origin without a trailing slash; '' for the same origin.
	baseUrl: string;
	auth: ClientAuth;
	// Any 401: the host resets the session and signs in again.
	onUnauthenticated: () => void;
	// Any 403 A-2FA: the host leads the user to the 2FA setup.
	onTwoFactorRequired?: () => void;
	authClient: AuthClient;
	// The host's translation of the texts the stores write themselves.
	translate: (key: string) => string;
	// Starts the crypto backend, on the first crypto call.
	createCryptoBackend: () => CryptoBackend;
	// Starts a disposable worker for the import and export files.
	createImportWorker?: () => Worker;
};

/// Configures the client once, before the stores are used.
export function createClient(config: ClientConfig) {
	setTransport(config.baseUrl, config.auth);
	setUnauthenticatedHandler(config.onUnauthenticated);
	if (config.onTwoFactorRequired)
		setTwoFactorRequiredHandler(config.onTwoFactorRequired);
	setAuthClient(config.authClient);
	setTranslate(config.translate);
	setCryptoBackend(config.createCryptoBackend, config.createImportWorker);
}
