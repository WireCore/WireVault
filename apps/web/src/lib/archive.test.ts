// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import {
	importExportWithKey,
	newExportKey,
	openExportKey,
	sealExport,
	sealExportWithKey,
} from '@wirevault/core-wasm';

// The export with attachments and its import, end to end through the real
// core (one in-process WASM for both workers): the ZIP, the export key, the
// attachment streams. Only the stores and the server are fakes.

vi.mock('../i18n', () => ({ i18n: { global: { t: (k: string) => k } } }));
vi.mock('./authClient', () => ({ authClient: {} }));
const store = vi.hoisted(() => ({
	vaults: [{ id: 'v1', name: 'Private', role: 'manage', orgId: null }],
	items: new Map<string, object>(),
	metas: new Map(),
	folders: [],
	attachments: new Map<string, object[]>(),
	transferContext: vi.fn(),
	downloadAttachment: vi.fn(),
	uploadAttachment: vi.fn(),
	createFolder: vi.fn(),
	load: vi.fn(),
}));
vi.mock('@wirevault/client/stores/items', () => ({
	useItemsStore: () => store,
}));
vi.mock('@wirevault/client/stores/orgs', () => ({
	useOrgsStore: () => ({ orgs: [] }),
}));
vi.mock('@wirevault/client/stores/vault', () => ({
	useVaultStore: () => ({ withProof: <T>(run: () => T) => run() }),
}));
const server = vi.hoisted(() => ({ importItems: vi.fn() }));
vi.mock('@wirevault/client/lib/vaultApi', async (original) => ({
	...(await original<object>()),
	...server,
	vaultHistory: async () => ({ entries: [], next: null }),
}));
vi.mock('@wirevault/client/crypto/cryptoApi', async (original) => {
	const real =
		await original<typeof import('@wirevault/client/crypto/cryptoApi')>();
	const { createInProcessBackend } =
		await import('@wirevault/client/crypto/inProcess');
	const wasm = readFileSync(
		resolve(
			import.meta.dirname,
			'../../../../packages/core-wasm/pkg/core_bg.wasm'
		)
	);
	const call = createInProcessBackend(wasm, {
		newExportKey,
		sealExport,
		sealExportWithKey,
		openExportKey,
		importExportWithKey,
	});
	return {
		...real,
		cryptoApi: real.createCryptoApi(call),
		openImportSession: () => ({
			api: real.createImportApi(call),
			terminate: () => {},
		}),
	};
});

import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
import {
	EXPORT_ENTRY,
	exportEncrypted,
	openArchive,
	runImport,
} from './transfer';
import { readZip } from './zip';

const PASSWORD = 'Zebra-Quilt-Ocean-Lamp-Rocket-42';
const content = Uint8Array.from({ length: (1 << 20) + 300 }, (_, i) => i % 7);
let saved: Blob[];

beforeEach(async () => {
	vi.clearAllMocks();
	saved = [];
	URL.createObjectURL = (blob: Blob) => (saved.push(blob), 'blob:x');
	URL.revokeObjectURL = () => {};
	vi.stubGlobal('document', { createElement: () => ({ click() {} }) });
	store.items = new Map([
		[
			'i1',
			{
				id: 'i1',
				vaultId: 'v1',
				revision: 1,
				deletedAt: null,
				updatedAt: '2026-12-15T00:00:00.000Z',
				item: {
					type: 'note',
					templateVersion: 1,
					title: 'Deploy',
					sections: [],
				},
			},
		],
	]);
	store.attachments = new Map([
		[
			'i1',
			[
				{
					id: 'a1',
					name: 'deploy.bin',
					size: content.length,
					mime: 'application/octet-stream',
				},
				// Its metadata does not open: not exported.
				{ id: 'a2', name: null, size: null, mime: '' },
			],
		],
	]);
	store.downloadAttachment.mockResolvedValue({
		name: 'deploy.bin',
		mime: 'application/octet-stream',
		data: new Blob([content]),
	});
	const vaultKey = await cryptoApi.newSymmetricKey();
	store.transferContext.mockReturnValue({
		vaultKeys: new Map([['v1', { handle: vaultKey, version: 1 }]]),
		itemKeys: new Map(),
		dataKey: await cryptoApi.newSymmetricKey(),
		userId: 'u1',
		alive: () => true,
	});
	server.importItems.mockResolvedValue({ imported: 1 });
	store.load.mockResolvedValue(undefined);
});

test('an export with attachments is a ZIP that imports again with its files', async () => {
	const signal = new AbortController().signal;
	await exportEncrypted(PASSWORD, signal, ['v1'], true);
	expect(store.downloadAttachment).toHaveBeenCalledExactlyOnceWith(
		'i1',
		'a1'
	);
	const entries = await readZip(saved[0]);
	expect(entries.size).toBe(2);
	// Encrypted: the plaintext is nowhere in the container.
	const raw = new Uint8Array(await saved[0].arrayBuffer());
	expect(Buffer.from(raw).includes(Buffer.from(content.slice(0, 64)))).toBe(
		false
	);

	const json = new Uint8Array(await entries.get(EXPORT_ENTRY)!.arrayBuffer());
	await expect(
		openArchive('wrong password', json, entries, signal)
	).rejects.toThrow('DECRYPT_FAILED');
	const { result, archive } = await openArchive(
		PASSWORD,
		json,
		entries,
		signal
	);
	expect(result.items[0].attachments).toEqual([
		expect.objectContaining({ name: 'deploy.bin', size: content.length }),
	]);
	const outcome = await runImport(result, signal, () => {}, 'v1', archive);
	expect(outcome.warnings).toEqual([]);
	const [newId] = server.importItems.mock.calls[0][1] as { id: string }[];
	const [itemId, file, name] = store.uploadAttachment.mock.calls[0] as [
		string,
		Blob,
		string,
	];
	expect([itemId, name]).toEqual([newId.id, 'deploy.bin']);
	expect(new Uint8Array(await file.arrayBuffer())).toEqual(content);
});

test('a damaged attachment in the container is counted, the item stays', async () => {
	const signal = new AbortController().signal;
	await exportEncrypted(PASSWORD, signal, ['v1'], true);
	const entries = await readZip(saved[0]);
	const [name, entry] = [...entries].find(([n]) => n !== EXPORT_ENTRY)!;
	// Cut at the block boundary: the reader refuses it.
	entries.set(name, entry.slice(0, 1024 * 1024 + 40));
	const json = new Uint8Array(await entries.get(EXPORT_ENTRY)!.arrayBuffer());
	const { result, archive } = await openArchive(
		PASSWORD,
		json,
		entries,
		signal
	);
	const outcome = await runImport(result, signal, () => {}, 'v1', archive);
	expect(outcome.items).toBe(1);
	expect(outcome.warnings.map((w) => w.code)).toEqual([
		'ATTACHMENT_NOT_IMPORTED',
	]);
	expect(store.uploadAttachment).not.toHaveBeenCalled();
});

test('without the option the export stays one JSON file', async () => {
	await exportEncrypted(PASSWORD, new AbortController().signal, ['v1']);
	expect(store.downloadAttachment).not.toHaveBeenCalled();
	expect(
		(JSON.parse(await saved[0].text()) as { format: string }).format
	).toBe('wirevault-export');
});
