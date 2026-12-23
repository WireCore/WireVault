import type { AppStateSource } from '@wirevault/client';
import { AppState, type ViewProps } from 'react-native';

const activity = new Set<() => void>();

/// Restarts the client's idle timer.
export const reportActivity = () => activity.forEach((listener) => listener());

/// For the root view: any touch, and typing. A TextInput's change event
/// bubbles up to it, from the soft keyboard and from a hardware keyboard
/// without touches (checked on the emulator; key presses do not bubble).
export const activityProps = {
	onTouchStart: reportActivity,
	onChange: reportActivity,
} as ViewProps;

/// The client's auto-lock input without a DOM (`createClient({ appState })`).
export const appStateSource: AppStateSource = {
	onActivity(listener) {
		activity.add(listener);
		return () => void activity.delete(listener);
	},
	onState(listener) {
		// iOS' `inactive` (app switcher, system sheets) is neither.
		const subscription = AppState.addEventListener('change', (state) => {
			if (state === 'active' || state === 'background') listener(state);
		});
		return () => subscription.remove();
	},
};
