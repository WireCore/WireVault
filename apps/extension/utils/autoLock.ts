import { storage } from 'wxt/utils/storage';
import { clearKey } from './unlocked';

/// Auto-lock: after this many minutes without use (1 to 240, default 15)
/// and when the screen locks; 0: only when the browser ends (which empties
/// `storage.session`).
export const autoLockMinutes = storage.defineItem<number>(
	'local:autoLockMinutes',
	{ fallback: 15 }
);

const LOCK = 'lock';

/// A use of the unlocked vault (popup, fill, generator, save, passkey): the
/// timer starts again. An alarm, so that it outlasts the service worker.
export async function touch() {
	const minutes = await autoLockMinutes.getValue();
	if (!minutes) await browser.alarms.clear(LOCK);
	else await browser.alarms.create(LOCK, { delayInMinutes: minutes });
}

/// Background: the lock alarm locks.
export async function onAlarm(alarm: Browser.alarms.Alarm) {
	if (alarm.name === LOCK) await clearKey();
}

/// Background: a locked screen locks, unless only the browser's end should.
export async function onIdle(state: `${Browser.idle.IdleState}`) {
	if (state === 'locked' && (await autoLockMinutes.getValue()))
		await clearKey();
}
