import { requireOptionalNativeModule, type EventSubscription } from 'expo';
import { Platform } from 'react-native';

/// The service's question: the vault's passkeys for a call of a page
/// (`host`, checked against the rpId already) or an app (`package`).
export type PasskeyQuery = {
	id: number;
	rpId: string;
	ids: string[];
	host: string | null;
	package: string | null;
};

// The Credential Manager provider (android/, Android 14+): the service's
// questions and the passkey sheet's answers (WirevaultPasskeyActivity).
type Passkeys = {
	/// Each passkey as [credentialId, userName, title]; null: locked.
	answer(id: number, found: [string, string, string][] | null): void;
	/// The sheet of the system's "WireVault": the vault is open now.
	unlocked(): void;
	/// A sign-in, checked against the call (rpId in the data; an app's
	/// login must store it). False if refused.
	finishGet(
		credentialId: string,
		userHandle: string,
		authenticatorData: string,
		signature: string,
		urls: string[],
		matches: (string | null)[]
	): boolean;
	finishCreate(
		credentialId: string,
		authenticatorData: string,
		attestationObject: string,
		publicKey: string
	): boolean;
	/// The vault holds an excluded credential (InvalidStateError).
	exists(): void;
	cancel(): void;
	/// A strong fingerprint is set up.
	canConfirm(): boolean;
	/// The system's fingerprint prompt; false when closed or failed.
	confirm(title: string, cancel: string): Promise<boolean>;
	addListener(
		name: 'query',
		listener: (query: PasskeyQuery) => void
	): EventSubscription;
};

/// Android 14+ only; null elsewhere (no passkey entry point then).
export const passkeys =
	Platform.OS === 'android' && Platform.Version >= 34
		? requireOptionalNativeModule<Passkeys>('WirevaultPasskeys')
		: null;
