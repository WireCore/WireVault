import { requireOptionalNativeModule } from 'expo';

// The Android autofill service (android/): the system setting, the fill
// sheet's answer (WirevaultAutofillActivity) and the login the system's save
// dialog hands over. Android only; null elsewhere.
type Autofill = {
	/// WireVault is the chosen autofill service (Settings.Secure).
	isEnabled(): boolean;
	/// The system's picker to choose WireVault, or, once chosen, the
	/// settings page to change it.
	openSettings(): void;
	/// The fill sheet's answer: fills the form if the login's URL fields
	/// (`urls` with their `matches`) fit the request; `asked`: an app
	/// without a match where the user picked the login. False if refused.
	fill(
		username: string,
		password: string,
		urls: string[],
		matches: (string | null)[],
		asked: boolean
	): boolean;
	/// Closes the sheet, the form stays as it was.
	cancel(): void;
	/// Closes the sheet and opens M-Neu with the site.
	newItem(): void;
	/// A login waits for M-Neu.
	hasSaved(): boolean;
	/// The waiting login, once.
	takeSaved(): {
		title: string;
		url: string;
		username: string | null;
		password: string | null;
	} | null;
};

export const autofill =
	requireOptionalNativeModule<Autofill>('WirevaultAutofill');
