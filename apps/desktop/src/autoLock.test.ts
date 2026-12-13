import { afterEach, beforeEach, expect, test } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, nextTick, type EffectScope } from 'vue';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { setAutoLockMinutes, startAutoLock } from './autoLock';
import { session } from './session';

let calls: { cmd: string; args: unknown }[];
let scope: EffectScope;
const sent = () =>
	calls
		.filter((c) => c.cmd === 'auto_lock')
		.map((c) => (c.args as { minutes: number }).minutes);
const a = { server: 'https://a.example', userId: 'A' };
const b = { server: 'https://a.example', userId: 'B' };

beforeEach(() => {
	setActivePinia(createPinia());
	scope = effectScope();
	localStorage.clear();
	calls = [];
	mockIPC((cmd, args) => void calls.push({ cmd, args }));
	Object.assign(session, { state: 'connected', ...a });
});
afterEach(() => {
	scope.stop();
	clearMocks();
});

test("Rust gets the account's minutes while unlocked and 0 while locked; a change and an account switch apply at once", async () => {
	setAutoLockMinutes(b, 30);
	const vault = useVaultStore();
	scope.run(() => startAutoLock());
	await nextTick();
	expect(sent()).toEqual([0]);

	// Unlocking: the default 15 minutes.
	vault.status = 'unlocked';
	await nextTick();
	expect(sent()).toEqual([0, 15]);

	// The settings page: 5 minutes, then only on quit.
	setAutoLockMinutes(a, 5);
	await nextTick();
	setAutoLockMinutes(a, 0);
	await nextTick();
	expect(sent()).toEqual([0, 15, 5, 0]);

	// Another account (locked in between) brings its own value.
	vault.status = 'locked';
	Object.assign(session, b);
	await nextTick();
	vault.status = 'unlocked';
	await nextTick();
	expect(sent()).toEqual([0, 15, 5, 0, 30]);
});

test('every use of the app reaches Rust (the measure where the system tells no idle time)', async () => {
	scope.run(() => startAutoLock());
	const used = () => calls.filter((c) => c.cmd === 'auto_lock_activity');
	await nextTick();
	expect(used()).toEqual([]);
	for (const event of [
		new KeyboardEvent('keydown'),
		new Event('pointerdown'),
	]) {
		calls = [];
		document.dispatchEvent(event);
		await nextTick();
		expect(used().length).toBeGreaterThan(0);
	}
});
