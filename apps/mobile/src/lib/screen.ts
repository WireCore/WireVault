import * as ScreenCapture from 'expo-screen-capture';
import { Platform } from 'react-native';
import { watch } from 'vue';

/// While the vault is unlocked: no screenshots or recordings, and nothing
/// readable in the app overview. Android: FLAG_SECURE (also blanks the
/// recent apps). iOS: a blur in the app switcher (unverified, no Mac here).
async function protectScreen(on: boolean) {
	if (on) {
		await ScreenCapture.preventScreenCaptureAsync();
		if (Platform.OS === 'ios')
			await ScreenCapture.enableAppSwitcherProtectionAsync();
	} else {
		await ScreenCapture.allowScreenCaptureAsync();
		if (Platform.OS === 'ios')
			await ScreenCapture.disableAppSwitcherProtectionAsync();
	}
}

/// Follows the vault store's status from now on; returns the stop function.
export const guardScreen = (vault: { status: string }) =>
	watch(
		() => vault.status === 'unlocked',
		(on) => void protectScreen(on),
		{ immediate: true, flush: 'sync' }
	);
