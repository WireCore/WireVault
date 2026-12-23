import {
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

/// At start: the boards' five minutes, and the lock when the app goes to the
/// background with "Sperren beim Verlassen" on. Returns the unsubscribe.
export function startLocking() {
	setAutoLockMinutes(AUTO_LOCK_MINUTES);
	return appStateSource.onState((state) => {
		if (
			state === 'background' &&
			lockOnLeave() &&
			useVaultStore().status === 'unlocked'
		)
			void lockVault();
	});
}
