import { requireNativeModule, requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

// The app's own native module (android/, ios/): the QR scanner without
// Google ML Kit (ZXing on Android, AVFoundation on iOS, unverified), the
// boot id and the sensitive clipboard.
type Device = {
	/// Changes with every restart of the phone: `count:<n>` (Android's boot
	/// count) or `time:<boot time in ms>`; null if unknown.
	bootId(): string | null;
	/// The QR code's text in the image at `uri`, or null.
	decodeQrImage(uri: string): Promise<string | null>;
	/// Puts `text` on the clipboard marked as sensitive and clears it after
	/// `seconds`, also when the app is in the background (Android: a short
	/// foreground service whose notification says `notice`, in the
	/// notification channel `channel`; never the value).
	copySensitive(
		text: string,
		seconds: number,
		notice: string,
		channel: string
	): void;
};

export const device = requireNativeModule<Device>('WirevaultDevice');

export type QrScannerProps = ViewProps & {
	torch?: boolean;
	onCode?: (event: { nativeEvent: { data: string } }) => void;
};

export const QrScanner = requireNativeView<QrScannerProps>('WirevaultDevice');
