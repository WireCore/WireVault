import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { createPinia, setActivePinia } from 'pinia';

const order = vi.hoisted(() => [] as string[]);
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({
	cryptoApi: { lockAll: vi.fn(async () => void order.push('lock')) },
}));
vi.mock('./session', () => ({
	disconnect: vi.fn(async () => {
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

test('signing out locks the vault first, then disconnects (which runs the cleanups)', async () => {
	const vault = useVaultStore();
	vault.status = 'unlocked';
	await createDesktopHost().signOut();
	expect(order).toEqual(['lock', 'disconnect']);
	expect(vault.status).toBe('locked');
});

test('the tray item "Sperren" locks the vault as the lock button does', async () => {
	const vault = useVaultStore();
	vault.status = 'unlocked';
	await onTrayLock();
	await emit('vault://lock');
	await vi.waitFor(() => expect(vault.status).toBe('locked'));
	expect(order).toEqual(['lock']);
});
