import type { AppStateSource } from '@wirevault/client';
import { AppState } from 'react-native';

const activity = new Set<() => void>();

/// A touch anywhere in the app (the root view's `onTouchStart`): restarts
/// the client's idle timer.
export const reportActivity = () => activity.forEach((listener) => listener());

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
