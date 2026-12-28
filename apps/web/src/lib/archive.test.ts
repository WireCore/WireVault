// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import {
	importExportWithKey,
	importFile,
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
type Folder = { id: string; parentId: string | null; name: string };
const store = vi.hoisted(() => ({
	vaults: [] as { id: string; folders: Folder[] }[],
	items: new Map<string, object>(),
	metas: new Map<string, object>(),
	// The personal folders of an account not converted yet.
	folders: [] as Folder[],
	places: new Map<string, string>(),
	placeOf: (id: string): string | null => store.places.get(id) ?? null,
	changeFolders:
		vi.fn<
			(
				vaultId: string,
				change: (folders: Folder[]) => Folder[]
			) => Promise<void>
		>(),
	attachments: new Map<string, object[]>(),
	transferContext: vi.fn(),
	downloadAttachment: vi.fn(),
	uploadAttachment: vi.fn(),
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
		importFile,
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

import {
	cryptoApi,
	openImportSession,
} from '@wirevault/client/crypto/cryptoApi';
import type { ImportItem } from '@wirevault/client/lib/vaultApi';
import type { ImportOptionsJs, ImportResultJs } from '@wirevault/core-wasm';
import { pathOf } from '@wirevault/client/lib/tree';
import {
	EXPORT_ENTRY,
	MAX_IMPORT_FILE,
	buildPayload,
	exportEncrypted,
	openArchive,
	readExportEntry,
	runImport,
} from './transfer';
import { readZip } from './zip';

const PASSWORD = 'Zebra-Quilt-Ocean-Lamp-Rocket-42';
const content = Uint8Array.from({ length: (1 << 20) + 300 }, (_, i) => i % 7);
let saved: Blob[];
let vaultKey: number;
const vault = (id: string, folders: Folder[] = []) => ({
	id,
	name: id,
	role: 'manage',
	orgId: null,
	folders,
});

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
	store.vaults = [vault('v1'), vault('v2')];
	store.metas = new Map();
	store.folders = [];
	store.places = new Map();
	store.changeFolders.mockImplementation(async (id, change) => {
		const v = store.vaults.find((v) => v.id === id)!;
		v.folders = change(structuredClone(v.folders));
	});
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
	vaultKey = await cryptoApi.newSymmetricKey();
	store.transferContext.mockReturnValue({
		vaultKeys: new Map(
			['v1', 'v2'].map((id) => [id, { handle: vaultKey, version: 1 }])
		),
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

// --- folders --------------------------------------------------------------

const folder = (id: string, parentId: string | null, name: string) => ({
	id,
	parentId,
	name,
});
const note = (title: string) => ({
	type: 'note',
	templateVersion: 1,
	title,
	sections: [],
});
/// Items `titles` of vault `vaultId`; `place`: their folder.
function addItems(vaultId: string, items: Record<string, string | null>) {
	for (const [title, place] of Object.entries(items)) {
		const id = `${vaultId}-${title}`;
		store.items.set(id, {
			id,
			vaultId,
			revision: 1,
			deletedAt: null,
			updatedAt: '2026-12-15T00:00:00.000Z',
			item: note(title),
		});
		if (place) store.places.set(id, place);
	}
}
const plain = (title: string, path: string | null) => ({
	item: note(title),
	folder: path,
	tags: [],
	favorite: false,
	trashed: false,
	history: [],
	createdAt: null,
});
const signal = () => new AbortController().signal;
const fixture = (name: string) =>
	new Uint8Array(
		readFileSync(
			resolve(
				import.meta.dirname,
				'../../../../crates/core/tests/fixtures/import',
				name
			)
		)
	);
const read = (file: Uint8Array, options: ImportOptionsJs = {}) =>
	openImportSession().api.importFile(file, options);
/// The export of `vaultIds`, read again.
async function exported(...vaultIds: string[]) {
	await exportEncrypted(PASSWORD, signal(), vaultIds);
	return read(new Uint8Array(await saved.at(-1)!.arrayBuffer()), {
		password: PASSWORD,
	});
}
const pathsOf = (folders: Folder[]) =>
	folders
		.map((f) =>
			pathOf(f.id, folders)
				.map((p) => p.name)
				.join('/')
		)
		.sort();
/// Title to folder path of the items sent to the server, read from their
/// sealed org metas; the personal metas must name no folder.
async function sentPlaces(vaultId: string) {
	const { folders } = store.vaults.find((v) => v.id === vaultId)!;
	const { dataKey } = store.transferContext() as { dataKey: number };
	const places: Record<string, string | null> = {};
	for (const [target, batch] of server.importItems.mock.calls as [
		string,
		ImportItem[],
	][]) {
		expect(target).toBe(vaultId);
		for (const e of batch) {
			const key = await cryptoApi.openItemKey(
				vaultKey,
				e.itemKey,
				vaultId,
				1
			);
			const { title } = await cryptoApi.openItem(key, e.data, e.id, 1, 1);
			expect(
				await cryptoApi.openUserData(
					dataKey,
					'item-meta',
					'u1',
					e.id,
					e.meta!
				)
			).toMatchObject({ folderId: null });
			if (!e.orgMeta) {
				places[title] = null;
				continue;
			}
			expect(e.orgMeta.itemKeyVersion).toBe(e.itemKeyVersion);
			const { folderId, collections } = (await cryptoApi.openItemOrgMeta(
				key,
				e.orgMeta.data,
				e.id,
				1
			)) as { folderId: string; collections: string[] };
			expect(collections).toEqual([]);
			places[title] = pathOf(folderId, folders)
				.map((p) => p.name)
				.join('/');
		}
	}
	return places;
}
const run = (result: ImportResultJs, target = 'v2') =>
	runImport(result, signal(), () => {}, target);

test('three levels of folders export and import to the same paths, in one change before the items', async () => {
	store.items = new Map();
	store.vaults[0].folders = [
		folder('c', 'b', 'LAN'),
		folder('b', 'a', 'Netz'),
		folder('a', null, 'Work'),
		folder('d', null, 'Empty'),
	];
	addItems('v1', { top: null, one: 'a', three: 'c' });
	const result = await exported('v1');
	const paths = ['Empty', 'Work', 'Work/Netz', 'Work/Netz/LAN'];
	expect(result.folders.toSorted()).toEqual(paths);

	server.importItems.mockImplementation(async () => {
		expect(store.changeFolders).toHaveBeenCalledOnce();
		return { imported: 3 };
	});
	await run(result);
	expect(server.importItems).toHaveBeenCalledOnce();
	expect(pathsOf(store.vaults[1].folders)).toEqual(paths);
	expect(await sentPlaces('v2')).toEqual({
		top: null,
		one: 'Work',
		three: 'Work/Netz/LAN',
	});

	// Again: the same paths are the same folders.
	const before = structuredClone(store.vaults[1].folders);
	server.importItems.mockResolvedValue({ imported: 3 });
	await run(result);
	expect(store.vaults[1].folders).toEqual(before);
});

test('two vaults with the same folder id do not mix, and the file has new ids', async () => {
	store.items = new Map();
	store.vaults[0].folders = [folder('same', null, 'Private')];
	store.vaults[1].folders = [
		folder('same', 'up', 'Shared'),
		folder('up', null, 'Team'),
	];
	addItems('v1', { mine: 'same' });
	addItems('v2', { ours: 'same' });
	const payload = await buildPayload(
		{ history: false, trashed: true, vaultIds: ['v1', 'v2'] },
		signal()
	);
	const ids = payload.folders.map((f) => f.id);
	expect(new Set(ids).size).toBe(3);
	expect(ids).not.toContain('same');
	const pathOfItem = Object.fromEntries(
		payload.items.map((i) => [
			i.item.title,
			pathOf(i.folderId!, payload.folders)
				.map((p) => p.name)
				.join('/'),
		])
	);
	expect(pathOfItem).toEqual({ mine: 'Private', ours: 'Team/Shared' });

	// Only the folders of the chosen vault.
	expect((await exported('v1')).folders).toEqual(['Private']);
});

test('old personal folders stay in the file for items without a new place', async () => {
	store.items = new Map();
	store.vaults[0].folders = [folder('n', null, 'New')];
	store.folders = [
		folder('p', null, 'Old'),
		folder('q', 'p', 'Deep'),
		folder('r', null, 'Unused'),
	];
	addItems('v1', { placed: 'n', waiting: null, lost: null });
	store.metas = new Map([
		['v1-placed', { folderId: 'p', tags: [], favorite: false }],
		['v1-waiting', { folderId: 'q', tags: ['t'], favorite: true }],
		['v1-lost', { folderId: 'gone', tags: [], favorite: false }],
	]);
	const result = await exported('v1');
	expect(result.folders.toSorted()).toEqual(['New', 'Old', 'Old/Deep']);
	expect(
		Object.fromEntries(result.items.map((i) => [i.item.title, i.folder]))
	).toEqual({ placed: 'New', waiting: 'Old/Deep', lost: null });
});

test('a tree with a circle, a missing parent or far too many levels still makes a file that opens', async () => {
	store.items = new Map();
	store.vaults[0].folders = [
		folder('x', 'y', 'X'),
		folder('y', 'x', 'Y'),
		folder('o', 'gone', 'Orphan'),
		...Array.from({ length: 130 }, (_, i) =>
			folder(`d${i}`, i ? `d${i - 1}` : null, `d${i}`)
		),
	];
	addItems('v1', { circle: 'y', orphan: 'o', deep: 'd129' });
	const result = await exported('v1');
	const byTitle = Object.fromEntries(
		result.items.map((i) => [i.item.title, i.folder])
	);
	expect(byTitle.circle).toBe('X/Y');
	expect(byTitle.orphan).toBe('Orphan');
	expect(byTitle.deep).toMatch(/^d0\/d1\/.*\/d99$/);
});

test('folders over 1000 or deeper than 20 fall back to the one above, with a warning and every item', async () => {
	store.vaults[1].folders = Array.from({ length: 978 }, (_, i) =>
		folder(`f${i}`, null, `f${i}`)
	);
	const deep = Array.from({ length: 22 }, (_, i) => `l${i + 1}`);
	const outcome = await run({
		folders: [deep.join('/'), 'a/b', 'a/c/d', 'e', 'f7/x', 'f8'],
		items: [
			plain('deep', deep.join('/')),
			plain('fits', 'a/b'),
			plain('over', 'a/c/d'),
			plain('top', 'e'),
			plain('below', 'f7/x'),
			plain('there', 'f8'),
		],
		warnings: [],
	});
	expect(outcome.items).toBe(6);
	expect(store.vaults[1].folders).toHaveLength(1000);
	expect(await sentPlaces('v2')).toEqual({
		deep: deep.slice(0, 20).join('/'),
		fits: 'a/b',
		over: 'a',
		top: null,
		below: 'f7',
		there: 'f8',
	});
	expect(outcome.warnings).toEqual(
		[
			[1, deep.join('/')],
			[3, 'a/c/d'],
			[4, 'e'],
			[5, 'f7/x'],
		].map(([rowOrIndex, detail]) => ({
			rowOrIndex,
			code: 'FOLDER_TRUNCATED',
			detail,
		}))
	);
});

test('a folder name is cut at 200 characters, never inside one', async () => {
	const long = '😀'.repeat(201);
	const outcome = await run({
		folders: [],
		items: [plain('one', long)],
		warnings: [],
	});
	expect(store.vaults[1].folders.map((f) => f.name)).toEqual([
		'😀'.repeat(200),
	]);
	expect(outcome.warnings.map((w) => w.code)).toEqual(['FOLDER_TRUNCATED']);
});

test('the change runs again on a tree changed elsewhere and matches names exactly in the same parent', async () => {
	const theirs = [
		folder('w', null, 'Work'),
		folder('l', 'gone', 'Lost'),
		folder('n', 'w', 'net'),
	];
	store.changeFolders.mockImplementation(async (_id, change) => {
		change([]);
		store.vaults[1].folders = change(theirs);
	});
	await run({
		folders: ['Work/Net', 'Lost'],
		items: [plain('one', 'Work/Net'), plain('two', 'Lost')],
		warnings: [],
	});
	const { folders } = store.vaults[1];
	expect(folders.slice(0, 3)).toEqual(theirs);
	expect(folders.slice(3)).toEqual([
		{ id: expect.any(String) as string, parentId: 'w', name: 'Net' },
	]);
	expect(await sentPlaces('v2')).toEqual({ one: 'Work/Net', two: 'Lost' });
});

test('a tree that cannot be written stops the import before any item; no folders, no write', async () => {
	store.changeFolders.mockRejectedValue(new Error('FOLDERS_UNREADABLE'));
	const file = { folders: ['A'], items: [plain('one', 'A')], warnings: [] };
	await expect(run(file)).rejects.toThrow('FOLDERS_UNREADABLE');
	expect(server.importItems).not.toHaveBeenCalled();

	store.changeFolders.mockClear();
	await run({ folders: [], items: [plain('one', null)], warnings: [] });
	expect(store.changeFolders).not.toHaveBeenCalled();
	expect(server.importItems).toHaveBeenCalledOnce();
});

test('the items are sealed under the vault key as it is after the folder change', async () => {
	const context = store.transferContext() as object;
	store.changeFolders.mockImplementation(async (_id, change) => {
		store.vaults[1].folders = change([]);
		// The key was rotated elsewhere: the store loaded the new one.
		store.transferContext.mockReturnValue({
			...context,
			vaultKeys: new Map([['v2', { handle: vaultKey, version: 2 }]]),
		});
	});
	await run({ folders: [], items: [plain('one', 'A')], warnings: [] });
	const [[, [sent]]] = server.importItems.mock.calls as [
		[string, ImportItem[]],
	];
	expect(sent.vaultKeyVersion).toBe(2);
});

test.each([
	['bitwarden.json', {}, 'Work'],
	['onepux.1pux', {}, 'Personal'],
	['kdbx4-aes-argon2d.kdbx', { password: 'correct horse' }, 'Work'],
])('%s: its folders land in the target vault', async (name, options, some) => {
	const result = await read(fixture(name), options);
	expect(result.folders).toContain(some);
	await run(result);
	expect(store.changeFolders.mock.calls.map((c) => c[0])).toEqual(['v2']);
	expect(store.vaults[0].folders).toEqual([]);
	const paths = pathsOf(store.vaults[1].folders);
	for (const path of result.folders) expect(paths).toContain(path);
	const places = await sentPlaces('v2');
	expect(Object.values(places)).toContain(some);
	for (const i of result.items.filter((i) => i.item.title))
		expect(Object.keys(places)).toContain(i.item.title);
});
