import { expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({
	vaults: [
		{ id: 'v1', role: 'write', orgId: 'o1', rotating: {} },
	] as object[],
	transferContext: vi.fn(),
}));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => store,
}));
vi.mock('@wirevault/client/crypto/cryptoApi', () => ({ cryptoApi: {} }));
vi.mock('@wirevault/client/lib/vaultApi', () => ({}));

import { runImport, saveFile } from './transfer';

const result = { items: [], warnings: [] } as never;
const run = () =>
	runImport(result, new AbortController().signal, () => {}, 'v1');

test('an import into a rotating vault without a write key says so instead of "not found"', async () => {
	store.transferContext.mockReturnValue({
		vaultKeys: new Map(),
		dataKey: 1,
		alive: () => true,
	});
	await expect(run()).rejects.toThrow('ROTATION_KEY_MISSING');
});

test('a vault that is not rotating stays "not found"', async () => {
	store.vaults = [{ id: 'v1', role: 'write', orgId: 'o1', rotating: null }];
	await expect(run()).rejects.toThrow('VAULT_NOT_FOUND');
});

test('a saved file gets a safe name, never a spoofed extension', () => {
	const click = vi
		.spyOn(HTMLAnchorElement.prototype, 'click')
		.mockImplementation(() => {});
	URL.createObjectURL = () => 'blob:x';
	URL.revokeObjectURL = () => {};
	saveFile('a\u202Efdp.exe', new Blob(['x']));
	expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(
		'afdp.exe'
	);
	click.mockRestore();
});
