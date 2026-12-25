import {
	autoLockMinutes,
	setAutoLockMinutes,
	useVaultStore,
} from '@wirevault/client/stores/vault';
import { appStateSource } from './appState';
import { LOCK_ON_LEAVE } from './storage';
// M-Einstellungen: "Sonst nach 5 Minuten." The client's idle timer counts
// them, and on the way back from the background the time spent there
// (`stores/vault.ts`): timers do not run in the background.
export const AUTO_LOCK_MINUTES = 5;

export const lockOnLeave = () => localStorage.getItem(LOCK_ON_LEAVE) === '1';

export function setLockOnLeave(on: boolean) {
	if (on) localStorage.setItem(LOCK_ON_LEAVE, '1');
	else localStorage.removeItem(LOCK_ON_LEAVE);
}

/// Locks ("Jetzt sperren", leaving the app, an ended session); the keys go
/// even if the backend fails.
export async function lockVault() {
	const vault = useVaultStore();
	try {
		await vault.lock();
	} finally {
		vault.reset();
	}
}

// In-app pickers open: Android reports `background` while one covers the
// app, which is no leaving.
let holds = 0;
// Since when the app is in the background (undefined: in front).
let hiddenAt: number | undefined;

/// Runs `work` (a document or photo picker) without the lock of "Sperren
/// beim Verlassen"; the auto-lock's time in the background still counts.
export async function withoutLeaveLock<T>(work: () => Promise<T>) {
	holds++;
	try {
		return await work();
	} finally {
		holds--;
	}
}

/// A service asks while the app is in the background, where no timer runs
/// and no AppState event comes: locks first if the auto-lock is due.
export async function lockIfDue() {
	if (
		hiddenAt !== undefined &&
		Date.now() - hiddenAt > autoLockMinutes() * 60_000 &&
		useVaultStore().status === 'unlocked'
	)
		await lockVault();
}

/// At start: the boards' five minutes, and the lock when the app goes to the
/// background with "Sperren beim Verlassen" on. Returns the unsubscribe.
export function startLocking() {
	setAutoLockMinutes(AUTO_LOCK_MINUTES);
	return appStateSource.onState((state) => {
		hiddenAt = state === 'background' ? Date.now() : undefined;
		if (
			state === 'background' &&
			!holds &&
			lockOnLeave() &&
			useVaultStore().status === 'unlocked'
		)
			void lockVault();
	});
}
