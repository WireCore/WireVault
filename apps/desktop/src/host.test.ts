import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { createPinia, setActivePinia } from 'pinia';

const order = vi.hoisted(() => [] as string[]);
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn(async () => void order.push('lock')) },
}));
// Every store's answer to "disconnect?" (`confirmDisconnect`).
const agreed = vi.hoisted(() => ({ value: true }));
vi.mock('./session', () => ({
	disconnect: vi.fn(async (before?: () => Promise<unknown>) => {
		order.push('confirm');
		if (!agreed.value) return false;
		await before?.();
		order.push('disconnect');
		return true;
	}),
}));

import { createDesktopHost, onTrayLock } from './host';
import { useVaultStore } from '@wirevault/client/stores/vault';

let calls: { cmd: string; args: unknown }[];

beforeEach(() => {
	setActivePinia(createPinia());
	order.length = 0;
	calls = [];
	mockIPC((cmd, args) => void calls.push({ cmd, args }), {
		shouldMockEvents: true,
	});
});
afterEach(() => clearMocks());

test('the desktop host opens web app paths through Rust, which checks the origin', async () => {
	const host = createDesktopHost();
	expect(host.kind).toBe('desktop');
	host.openWebApp('/settings');
	await vi.waitFor(() =>
		expect(calls).toEqual([
			{ cmd: 'open_web_app', args: { path: '/settings' } },
		])
	);
});

test('signing out asks the stores first, then locks and disconnects (which runs the cleanups); the button says "Trennen"', async () => {
	const vault = useVaultStore();
	vault.status = 'unlocked';
	agreed.value = true;
	const host = createDesktopHost();
	await host.signOut();
	expect(order).toEqual(['confirm', 'lock', 'disconnect']);
	expect(vault.status).toBe('locked');
	expect(host.signOutLabel).toBe('desktop.disconnect');
});

test('a "no" when signing out keeps the vault unlocked and connected', async () => {
	const vault = useVaultStore();
	vault.status = 'unlocked';
	agreed.value = false;
	await createDesktopHost().signOut();
	expect(order).toEqual(['confirm']);
	expect(vault.status).toBe('unlocked');
});

test('a lock from Rust (tray, auto-lock, system) locks the vault as the lock button does and then confirms it', async () => {
	const vault = useVaultStore();
	vault.status = 'unlocked';
	await onTrayLock();
	await emit('vault://lock');
	await vi.waitFor(() => expect(vault.status).toBe('locked'));
	expect(order).toEqual(['lock']);
	// Unconfirmed, Rust sends it again on its next tick.
	await vi.waitFor(() =>
		expect(calls).toContainEqual({
			cmd: 'auto_lock',
			args: { minutes: 0 },
		})
	);
});
