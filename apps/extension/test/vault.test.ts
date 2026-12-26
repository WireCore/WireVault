import { createPinia, setActivePinia } from 'pinia';
import { expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { connection } from '../utils/session';
import { saveKey } from '../utils/unlocked';
import { useItemsStore } from '@wirevault/client/stores/items';
import { restore, startClient, sync } from '../utils/vault';

vi.mock('../utils/idb', () => import('./idbMemory'));
const adopt = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({ status: 'locked', adopt, lock: vi.fn() }),
}));
vi.mock('@wirevault/client/lib/keysApi', () => ({
	getMyKeys: async () => ({ keyId: 1 }),
}));

test('opening from the unlocked state wipes the key bytes once imported', async () => {
	fakeBrowser.reset();
	Object.assign(fakeBrowser.storage.session, { setAccessLevel: vi.fn() });
	setActivePinia(createPinia());
	const imported: Uint8Array[] = [];
	startClient(() => async <T>(request: object) => {
		const { type, args } = request as { type: string; args: unknown[] };
		if (type === 'importKey') imported.push(args[0] as Uint8Array);
		return 7 as T;
	});
	await connection.setValue({
		server: 'http://localhost:8080',
		token: 't',
		sessionId: 's1',
		userId: 'u1',
	});
	await saveKey(new Uint8Array(32).fill(9));
	expect(await restore()).toBe(true);
	expect(adopt).toHaveBeenCalledWith(7, { keyId: 1 });
	expect(imported).toHaveLength(1);
	expect(imported[0]).toEqual(new Uint8Array(32));
});

test('the background syncs with the writes that follow a sync; only the popup leaves them out', async () => {
	// The popup asks `load({ afterSync: false })` (popup.test.ts); the
	// background's sync is the one that runs them.
	const load = vi.spyOn(useItemsStore(), 'load').mockResolvedValue(undefined);
	expect(await sync()).toBe(true);
	expect(load).toHaveBeenCalledOnce();
	expect(load.mock.calls[0]).toEqual([]);
});
