import { requireOptionalNativeModule } from 'expo';

// The app's side of the iOS credential provider extension (ios/ and
// ios-extension/, unverified: no Mac). iOS only; null elsewhere.
type Credentials = {
	/// Replaces the hand-over in the App Group's Keychain (only Face ID of
	/// the current enrolment opens it) and the system's passkey list, each
	/// as [credentialId, rpId, userName, userHandle, item id].
	store(
		handover: string,
		passkeys: [string, string, string, string, string][]
	): Promise<void>;
	/// Deletes the hand-over and the system's passkey list.
	clear(): Promise<void>;
	/// The passkeys the extension made since (a JSON list), or null.
	pending(): string | null;
	/// Deletes these of them (credential ids), once saved.
	dropPending(ids: string[]): void;
};

export const credentials = requireOptionalNativeModule<Credentials>(
	'WirevaultCredentials'
);
