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

const audit = vi.hoisted(() => ({ at: [] as number[], report: vi.fn() }));
vi.mock('@wirevault/client/lib/auditApi', () => ({
	reportExport: audit.report,
}));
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
const limit = vi.hoisted(() => vi.fn());
vi.mock('@wirevault/client/lib/attachmentApi', async (original) => ({
	...(await original<object>()),
	attachmentLimit: limit,
}));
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
	MAX_IMPORT_FILE,
	exportEncrypted,
	openArchive,
	readExportEntry,
	runImport,
} from './transfer';
import { readZip } from './zip';

const PASSWORD = 'Zebra-Quilt-Ocean-Lamp-Rocket-42';
const content = Uint8Array.from({ length: (1 << 20) + 300 }, (_, i) => i % 7);
let saved: Blob[];

beforeEach(async () => {
	vi.clearAllMocks();
	saved = [];
	audit.at = [];
	audit.report.mockImplementation(async () => {
		audit.at.push(saved.length);
	});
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
	limit.mockResolvedValue(25 * 1024 * 1024);
});

test('an export with attachments is a ZIP that imports again with its files', async () => {
	const signal = new AbortController().signal;
	const report = await exportEncrypted(PASSWORD, signal, ['v1'], true);
	expect(store.downloadAttachment).toHaveBeenCalledExactlyOnceWith(
		'i1',
		'a1'
	);
	// The one whose metadata does not open is named in the report.
	expect(report.skipped).toEqual([{ title: 'Deploy', name: null }]);
	// Reported once, before the file was offered.
	expect(audit.at).toEqual([0]);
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

const apiError = (code: string, status: number) =>
	Object.assign(new Error(code), { code, status });

test('a file missing on the server is left out and named; the rest is exported', async () => {
	const signal = new AbortController().signal;
	store.attachments.set('i1', [
		{ id: 'gone', name: 'lost.pem', size: 4, mime: 'text/plain' },
		{ id: 'a1', name: 'deploy.bin', size: content.length, mime: '' },
	]);
	store.downloadAttachment.mockImplementation(async (_item, id: string) => {
		if (id === 'gone') throw apiError('AT-NF', 404);
		return { name: 'deploy.bin', mime: '', data: new Blob([content]) };
	});
	const report = await exportEncrypted(PASSWORD, signal, ['v1'], true);
	expect(report.skipped).toEqual([{ title: 'Deploy', name: 'lost.pem' }]);
	const entries = await readZip(saved[0]);
	expect(entries.size).toBe(2);
	const { result } = await openArchive(
		PASSWORD,
		await readExportEntry(entries),
		entries,
		signal
	);
	expect(result.items[0].attachments?.map((a) => a.name)).toEqual([
		'deploy.bin',
	]);
	// Any other failure still stops the export.
	store.downloadAttachment.mockRejectedValue(apiError('SN-QUOTA', 409));
	await expect(
		exportEncrypted(PASSWORD, signal, ['v1'], true)
	).rejects.toMatchObject({ code: 'SN-QUOTA' });
});

test('an export entry above the import file limit is refused before it is read', async () => {
	const read = vi.fn();
	const huge = {
		size: MAX_IMPORT_FILE + 1,
		arrayBuffer: read,
	} as unknown as Blob;
	await expect(
		readExportEntry(new Map([[EXPORT_ENTRY, huge]]))
	).rejects.toThrow('IMPORT_TOO_LARGE');
	expect(read).not.toHaveBeenCalled();
	await expect(readExportEntry(new Map())).rejects.toThrow('IMPORT_FORMAT');
});

test('an attachment above the server limit is not opened; one of another size than listed is refused', async () => {
	const signal = new AbortController().signal;
	// The store lists it 10 bytes short: the export says so in its payload.
	store.attachments.set('i1', [
		{ id: 'a1', name: 'deploy.bin', size: content.length - 10, mime: '' },
	]);
	await exportEncrypted(PASSWORD, signal, ['v1'], true);
	const entries = await readZip(saved[0]);
	const json = await readExportEntry(entries);

	let opened = await openArchive(PASSWORD, json, entries, signal);
	const readerOpen = vi.spyOn(opened.archive.api, 'fileReaderOpen');
	limit.mockResolvedValue(1024);
	let outcome = await runImport(
		opened.result,
		signal,
		() => {},
		'v1',
		opened.archive
	);
	expect(outcome.warnings.map((w) => w.code)).toEqual([
		'ATTACHMENT_NOT_IMPORTED',
	]);
	expect(readerOpen).not.toHaveBeenCalled();

	limit.mockResolvedValue(25 * 1024 * 1024);
	opened = await openArchive(PASSWORD, json, entries, signal);
	outcome = await runImport(
		opened.result,
		signal,
		() => {},
		'v1',
		opened.archive
	);
	expect(outcome.warnings.map((w) => w.code)).toEqual([
		'ATTACHMENT_NOT_IMPORTED',
	]);
	expect(store.uploadAttachment).not.toHaveBeenCalled();
});

test('files of a 1pux or kdbx item are uploaded with a clean name and a guessed type; a refused one is counted', async () => {
	const file = (name: string) => ({
		name,
		mime: 'application/octet-stream',
		data: Uint8Array.of(1, 2, 3),
	});
	const progress: unknown[] = [];
	store.uploadAttachment.mockImplementation(
		async (_id: string, _blob: Blob, name: string) => {
			if (name === 'big.bin')
				throw Object.assign(new Error('ATTACHMENT_TOO_LARGE'));
			if (name === 'quota.bin') throw new Error('AT-QUOTA');
		}
	);
	const outcome = await runImport(
		{
			folders: [],
			warnings: [],
			items: [
				{
					item: {
						type: 'note',
						templateVersion: 1,
						title: 'T',
						sections: [],
					},
					folder: null,
					tags: [],
					favorite: false,
					trashed: false,
					history: [],
					createdAt: null,
					files: [
						file('..\\x/scan\u0000.PDF'),
						file('big.bin'),
						file('quota.bin'),
					],
				},
			],
		},
		new AbortController().signal,
		(p) => progress.push(p),
		'v1'
	);
	expect(outcome.items).toBe(1);
	const [, blob, name] = store.uploadAttachment.mock.calls[0] as [
		string,
		Blob,
		string,
	];
	expect([name, blob.type]).toEqual(['scan_.PDF', 'application/pdf']);
	expect(outcome.warnings).toEqual([
		{ rowOrIndex: 0, code: 'ATTACHMENT_TOO_LARGE', detail: 'big.bin' },
		{ rowOrIndex: 0, code: 'ATTACHMENT_NOT_IMPORTED', detail: 'quota.bin' },
	]);
	expect(progress.at(-1)).toEqual({ phase: 'files', done: 3, total: 3 });
});
