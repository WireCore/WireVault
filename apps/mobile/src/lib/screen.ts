import * as ScreenCapture from 'expo-screen-capture';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

// Screens that show vault content are protected: no screenshots or
// recordings, nothing readable in the app overview. Android: FLAG_SECURE
// (also blanks the recent apps). iOS: blocked capture and a blur in the app
// switcher (unverified, no Mac here).

let holders = 0;
// Every change waits for the one before, so the native calls arrive in the
// order of the requests (protect, release, protect …).
let queue: Promise<unknown> = Promise.resolve();

function apply(on: boolean): Promise<void> {
	const next = queue.then(async () => {
		if (on) {
			await ScreenCapture.preventScreenCaptureAsync();
			if (Platform.OS === 'ios')
				await ScreenCapture.enableAppSwitcherProtectionAsync();
		} else {
			await ScreenCapture.allowScreenCaptureAsync();
			if (Platform.OS === 'ios')
				await ScreenCapture.disableAppSwitcherProtectionAsync();
		}
	});
	queue = next.catch(() => {});
	return next;
}

export type Protection = 'pending' | 'on' | 'failed';

/// Protects the screen while the calling component is mounted. Render vault
/// content only once this says `on`: the flag is then set before the content's
/// first frame. `failed` (the flag could not be set): render nothing, fail
/// closed. Nested callers share the protection; the last to go lifts it.
export function useProtectedScreen(): Protection {
	const [state, setState] = useState<Protection>('pending');
	useEffect(() => {
		let live = true;
		holders++;
		void apply(true).then(
			() => live && setState('on'),
			() => live && setState('failed')
		);
		return () => {
			live = false;
			// A failed lift keeps the flag on: the safe side.
			if (--holders === 0) apply(false).catch(() => {});
		};
	}, []);
	return state;
}
