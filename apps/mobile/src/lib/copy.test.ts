import type { DecryptedItem } from '@wirevault/client/stores/items';
import { beforeEach, expect, it, vi } from 'vitest';

const device = vi.hoisted(() => ({ copySensitive: vi.fn() }));
vi.mock('../../modules/device', () => ({ device }));
vi.mock('expo-constants', () => ({
	default: { expoConfig: { version: '0.1.0' } },
}));
const store = vi.hoisted(() => ({
	vaults: [] as { id: string; suspended?: boolean }[],
	shared: new Map<string, unknown>(),
	setMeta: vi.fn(),
}));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => store,
}));

const { CLEAR_AFTER_SECONDS, copySecret, setFavorite } = await import('./copy');
const { compat } = await import('./compat');

const entry = (id: string, vaultId = 'v1') =>
	({ id, vaultId }) as DecryptedItem;

beforeEach(() => {
	vi.clearAllMocks();
	store.setMeta.mockResolvedValue(undefined);
	store.vaults = [{ id: 'v1' }, { id: 'sus', suspended: true }];
	store.shared = new Map([['shared', {}]]);
	compat.readOnly = false;
});

it('copies as sensitive and has it cleared after 30 seconds', () => {
	copySecret('Kran-7Lotse');
	expect(CLEAR_AFTER_SECONDS).toBe(30);
	// The notification names the clear, never the value.
	expect(device.copySensitive).toHaveBeenCalledWith(
		'Kran-7Lotse',
		30,
		'Zwischenablage wird in 30 s geleert',
		'Zwischenablage'
	);
	expect(store.setMeta).not.toHaveBeenCalled();
});

it('counts a copy from an item as its last use', () => {
	copySecret('x', entry('a'));
	expect(store.setMeta).toHaveBeenCalledWith('a', {
		lastUsedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as string,
	});
});

it('writes nothing while the app only reads, for shared items and in suspended vaults', async () => {
	compat.readOnly = true;
	copySecret('x', entry('a'));
	await setFavorite(entry('a'), true);
	compat.readOnly = false;
	copySecret('x', entry('shared', 'foreign'));
	copySecret('x', entry('b', 'sus'));
	await setFavorite(entry('b', 'sus'), true);
	expect(store.setMeta).not.toHaveBeenCalled();
	// The copy itself still works (M-Nur-lesen: "Kopieren … geht weiter").
	expect(device.copySensitive).toHaveBeenCalledTimes(3);
});

it('sets the favorite where the meta may change', async () => {
	await setFavorite(entry('a'), true);
	expect(store.setMeta).toHaveBeenCalledWith('a', { favorite: true });
});
