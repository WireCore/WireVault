import { beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { autoLockMinutes, onAlarm, onIdle, touch } from '../utils/autoLock';
import { loadKey, saveKey } from '../utils/unlocked';

beforeEach(() => {
	fakeBrowser.reset();
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
});

test('each use starts the lock timer again: 15 minutes by default, 1 to 240 as set, none for "when the browser closes"', async () => {
	await touch();
	expect((await fakeBrowser.alarms.get('lock'))?.scheduledTime).toBeCloseTo(
		Date.now() + 15 * 60_000,
		-3
	);
	await autoLockMinutes.setValue(240);
	await touch();
	expect((await fakeBrowser.alarms.get('lock'))?.scheduledTime).toBeCloseTo(
		Date.now() + 240 * 60_000,
		-3
	);
	await autoLockMinutes.setValue(0);
	await touch();
	expect(await fakeBrowser.alarms.get('lock')).toBeUndefined();
});

test('the lock alarm and a locked screen remove the unlocked state', async () => {
	await saveKey(new Uint8Array(32));
	await onAlarm({ name: 'lock', scheduledTime: 0 } as Browser.alarms.Alarm);
	expect(await loadKey()).toBeNull();

	await saveKey(new Uint8Array(32));
	await onIdle('idle');
	expect(await loadKey()).not.toBeNull();
	await onIdle('locked');
	expect(await loadKey()).toBeNull();

	// "When the browser closes": the locked screen does not lock.
	await autoLockMinutes.setValue(0);
	await saveKey(new Uint8Array(32));
	await onIdle('locked');
	expect(await loadKey()).not.toBeNull();
});
