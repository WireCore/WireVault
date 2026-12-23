import type {
	ExportAttachmentJs,
	ExportHistoryJs,
	ExportItemJs,
	ExportPayloadJs,
	ImportedFileJs,
	ImportResultJs,
	ImportWarningJs,
	ItemJs,
} from '@wirevault/core-wasm';
import { onBeforeUnmount, watch } from 'vue';
import {
	cryptoApi,
	openImportSession,
	type ImportApi,
} from '@wirevault/client/crypto/cryptoApi';
import { i18n } from '../i18n';
import { targetVault } from '../components/vault/model';
import { useItemsStore, type VaultInfo } from '@wirevault/client/stores/items';
import { useOrgsStore } from '@wirevault/client/stores/orgs';
import { useVaultStore } from '@wirevault/client/stores/vault';
import {
	attachmentLimit,
	openStream,
	sealStream,
} from '@wirevault/client/lib/attachmentApi';
import { reportExport } from '@wirevault/client/lib/auditApi';
import { errorCode } from '@wirevault/client/lib/errors';
import { safeFileName } from '@wirevault/client/lib/fileName';
import { uuidv7 } from '@wirevault/client/lib/uuid';
import * as api from '@wirevault/client/lib/vaultApi';
import type { ImportItem } from '@wirevault/client/lib/vaultApi';
import { guessMime } from './importFiles';
import { writeZip } from './zip';

const MIB = 1024 * 1024;
export const MAX_IMPORT_FILE = 64 * MIB;
/// A container with attachments: what a ZIP without ZIP64 holds.
export const MAX_ARCHIVE_FILE = 4 * 1024 * MIB - 1;
/// The export file's name inside the container; each attachment is
/// `attachments/<id>` (docs/CLIENT.md, Export format v1).
export const EXPORT_ENTRY = 'export.wvx.json';
export const attachmentEntry = (id: string) => `attachments/${id}`;
const BATCH_ITEMS = 100;
const BATCH_BYTES = 6 * MIB;
// The server's body limit is 8 MiB; a little room for the JSON around the items.
const BODY_BYTES = 8 * MIB - 64 * 1024;
const MAX_HISTORY = 100;
// The server's limit per item (`ATTACHMENTS_PER_ITEM`).
const MAX_ATTACHMENTS = 100;
const MAX_FOLDER_NAME = 200;
const FIRST_VERSION = 1;
const SCHEMA_VERSION = 1;

// A JSON round trip drops reactive proxies so the worker can receive the value.
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/// Lock always wins: every transfer step checks this and stops with `LOCKED`.
function guardOf(alive: () => boolean, signal: AbortSignal) {
	return () => {
		if (signal.aborted || !alive()) throw new Error('LOCKED');
	};
}

/// An abort signal that fires when the vault locks or the page is left, with a
/// hook to drop the caller's intermediate data.
export function useTransferJob(onAbort: () => void) {
	const vault = useVaultStore();
	let controller = new AbortController();
	function abort() {
		controller.abort();
		controller = new AbortController();
		onAbort();
	}
	watch(
		() => vault.status,
		(status) => {
			if (status !== 'unlocked') abort();
		}
	);
	onBeforeUnmount(abort);
	return { signal: () => controller.signal };
}

/// Runs `work` in a fresh import worker and terminates it afterwards, or as
/// soon as `signal` fires.
export async function inImportWorker<T>(
	signal: AbortSignal,
	work: (api: ImportApi) => Promise<T>
): Promise<T> {
	if (signal.aborted) throw new Error('LOCKED');
	const session = openImportSession();
	const stop = () => session.terminate();
	signal.addEventListener('abort', stop);
	try {
		return await Promise.race([
			work(session.api),
			new Promise<never>((_, reject) =>
				signal.addEventListener('abort', () =>
					reject(new Error('LOCKED'))
				)
			),
		]);
	} finally {
		signal.removeEventListener('abort', stop);
		session.terminate();
	}
}

const today = () => new Date().toISOString().slice(0, 10);

/// Hands text to the browser as a file. The Object URL lives a moment longer:
/// Firefox can cancel the download if it dies right after the click.
export function download(name: string, content: string, type: string) {
	saveFile(name, new Blob([content], { type }));
}

/// Hands a file to the browser (the desktop app saves it to the downloads
/// folder).
export function saveFile(name: string, file: Blob) {
	const url = URL.createObjectURL(file);
	const link = document.createElement('a');
	link.href = url;
	link.download = safeFileName(name, 'download');
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/// `<title>.<extension>` without characters file systems refuse.
export const fileName = (title: string, extension: string) =>
	// eslint-disable-next-line no-control-regex
	`${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'ssh-key'}.${extension}`;

// The creation time is in the UUIDv7 of the item; other ids fall back.
function createdAt(id: string, fallback: string) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7/.test(id)) return fallback;
	return new Date(
		parseInt(id.replace(/-/g, '').slice(0, 12), 16)
	).toISOString();
}

/// Whether the org of vault `v` forbids its members to export it. Fails
/// closed: an org vault of an org not known here. Enforced by this client
/// only.
export function exportBlocked(v: VaultInfo) {
	if (!v.orgId) return false;
	const org = useOrgsStore().orgs.find((o) => o.id === v.orgId);
	return !org || (!org.policy.exportAllowed && org.role === 'member');
}

/// All items of the chosen vaults as an export payload (data vaults are not
/// in `store.vaults`, so they never get in). Nothing chosen is EXPORT_EMPTY,
/// a vault whose org forbids it (meanwhile) EXPORT_BLOCKED. The history comes page by page
/// from the server and is decrypted here; versions that do not open are left
/// Where each exported attachment comes from (by its export id), and those
/// left out: the export report names them by item title and file name
/// (`null`: its metadata does not open).
export type SkippedAttachment = { title: string; name: string | null };
type ExportAttachments = {
	sources: Map<
		string,
		{ itemId: string; attachmentId: string; title: string; name: string }
	>;
	skipped: SkippedAttachment[];
};

/// out. Folders: those an exported item sits in, plus their ancestors. With
/// `attachments` each item lists its readable attachments under new ids;
/// the map gets where each one comes from.
export async function buildPayload(
	options: {
		history: boolean;
		trashed: boolean;
		vaultIds: string[];
		attachments?: ExportAttachments;
	},
	signal: AbortSignal
): Promise<ExportPayloadJs> {
	const store = useItemsStore();
	const ctx = store.transferContext();
	const guard = guardOf(ctx.alive, signal);
	const chosen = store.vaults.filter((v) => options.vaultIds.includes(v.id));
	if (!chosen.length) throw new Error('EXPORT_EMPTY');
	if (chosen.some(exportBlocked)) throw new Error('EXPORT_BLOCKED');
	const history = new Map<
		string,
		(ExportHistoryJs & { revision: number })[]
	>();

	if (options.history)
		for (const vault of chosen) {
			let after: string | undefined;
			do {
				guard();
				const page = await useVaultStore().withProof(() =>
					api.vaultHistory(vault.id, after)
				);
				guard();
				for (const e of page.entries) {
					const key = ctx.itemKeys.get(e.itemId);
					if (!key) continue;
					try {
						const item = await cryptoApi.openItem(
							key.handle,
							e.data,
							e.itemId,
							e.itemKeyVersion,
							e.schemaVersion
						);
						const list = history.get(e.itemId) ?? [];
						list.push({
							item,
							createdAt: e.createdAt,
							revision: e.revision,
						});
						history.set(e.itemId, list);
					} catch {
						// A version that does not open stays out of the file.
					}
				}
				after = page.next ?? undefined;
			} while (after);
		}
	guard();

	const items: ExportItemJs[] = [];
	const chosenIds = new Set(chosen.map((v) => v.id));
	for (const entry of store.items.values()) {
		if (!chosenIds.has(entry.vaultId)) continue;
		if (!options.trashed && entry.deletedAt) continue;
		const meta = store.metas.get(entry.id);
		items.push({
			item: entry.item,
			folderId: store.folders.some((f) => f.id === meta?.folderId)
				? meta!.folderId
				: null,
			tags: meta?.tags ?? [],
			favorite: meta?.favorite ?? false,
			trashed: !!entry.deletedAt,
			createdAt: createdAt(entry.id, entry.updatedAt),
			updatedAt: entry.updatedAt,
			history: (history.get(entry.id) ?? [])
				.sort((a, b) => a.revision - b.revision)
				.map(({ item, createdAt }) => ({ item, createdAt })),
			...(options.attachments && {
				attachments: (store.attachments.get(entry.id) ?? []).flatMap(
					(a) => {
						if (a.name === null || a.size === null) {
							options.attachments!.skipped.push({
								title: entry.item.title,
								name: null,
							});
							return [];
						}
						const id = uuidv7();
						options.attachments!.sources.set(id, {
							itemId: entry.id,
							attachmentId: a.id,
							title: entry.item.title,
							name: a.name,
						});
						return [
							{ id, name: a.name, size: a.size, mime: a.mime },
						];
					}
				),
			}),
		});
	}
	const used = new Set<string>();
	for (const { folderId } of items) {
		let id = folderId;
		while (id && !used.has(id)) {
			const folder = store.folders.find((f) => f.id === id);
			if (!folder) break;
			used.add(id);
			id = folder.parentId;
		}
	}
	return clean({
		exportedAt: new Date().toISOString(),
		folders: store.folders
			.filter((f) => used.has(f.id))
			.map((f) => ({
				id: f.id,
				// A parent that is gone here would dangle in the file.
				parentId:
					f.parentId && used.has(f.parentId) ? f.parentId : null,
				name: f.name,
			})),
		items,
	});
}

/// The encrypted export; with `attachments` (and any there) a ZIP of the
/// export file and each attachment, opened here and sealed again as a block
/// stream under the export key (its id from the payload). An attachment
/// whose file is missing on the server (`AT-NF`) or damaged is left out and
/// named in the returned report; so is one whose metadata does not open.
export async function exportEncrypted(
	password: string,
	signal: AbortSignal,
	vaultIds: string[],
	attachments = false
): Promise<{ skipped: SkippedAttachment[] }> {
	const files: ExportAttachments | undefined = attachments
		? { sources: new Map(), skipped: [] }
		: undefined;
	const payload = await buildPayload(
		{ history: true, trashed: true, vaultIds, attachments: files },
		signal
	);
	const skipped = files?.skipped ?? [];
	if (!files?.sources.size) {
		const file = await inImportWorker(signal, (w) =>
			w.sealExport(password, payload)
		);
		if (signal.aborted) throw new Error('LOCKED');
		await reportExport();
		download(
			`wirevault-export-${today()}.wvx.json`,
			file,
			'application/json'
		);
		return { skipped };
	}
	const { sources } = files;
	const store = useItemsStore();
	const guard = guardOf(store.transferContext().alive, signal);
	const archive = await inImportWorker(signal, async (w) => {
		const key = await w.newExportKey(password);
		const entries: { name: string; data: Blob }[] = [];
		const missing = new Set<string>();
		for (const [id, from] of sources) {
			guard();
			let data: Blob;
			try {
				({ data } = await store.downloadAttachment(
					from.itemId,
					from.attachmentId
				));
			} catch (error) {
				if (
					!LOST.includes(
						errorCode(error) ?? (error as Error)?.message
					)
				)
					throw error;
				missing.add(id);
				skipped.push({ title: from.title, name: from.name });
				continue;
			}
			guard();
			entries.push({
				name: attachmentEntry(id),
				data: await sealStream(w, key, id, data.stream(), data.size),
			});
		}
		for (const item of payload.items)
			item.attachments = item.attachments?.filter(
				(a) => !missing.has(a.id)
			);
		const file = await w.sealExportWithKey(key, payload);
		return writeZip([
			{ name: EXPORT_ENTRY, data: new Blob([file]) },
			...entries,
		]);
	});
	if (signal.aborted) throw new Error('LOCKED');
	await reportExport();
	saveFile(`wirevault-export-${today()}.wvx.zip`, archive);
	return { skipped };
}

// A file the export cannot take: gone on the server, or damaged.
const LOST = ['AT-NF', 'DECRYPT_FAILED'];

/// The export file of a container: `IMPORT_TOO_LARGE` above the limit of a
/// plain export file, before anything of it is read.
export async function readExportEntry(entries: Map<string, Blob>) {
	const json = entries.get(EXPORT_ENTRY);
	if (!json) throw new Error('IMPORT_FORMAT');
	if (json.size > MAX_IMPORT_FILE) throw new Error('IMPORT_TOO_LARGE');
	return new Uint8Array(await json.arrayBuffer());
}

/// A container being imported: its entries, and the worker that holds its
/// export key (`key`) until `close` (or the lock) ends it.
export type ImportArchive = {
	entries: Map<string, Blob>;
	api: ImportApi;
	key: number;
	close: () => void;
};

/// Opens the export file `file` of a container (`entries`) with `password`
/// in an import worker that stays for its attachments.
export async function openArchive(
	password: string,
	file: Uint8Array,
	entries: Map<string, Blob>,
	signal: AbortSignal
): Promise<{ result: ImportResultJs; archive: ImportArchive }> {
	if (signal.aborted) throw new Error('LOCKED');
	const session = openImportSession();
	const close = () => session.terminate();
	signal.addEventListener('abort', close);
	try {
		const opened = async () => {
			const key = await session.api.openExportKey(password, file);
			return {
				key,
				result: await session.api.importExportWithKey(key, file),
			};
		};
		const { key, result } = await Promise.race([
			opened(),
			new Promise<never>((_, reject) =>
				signal.addEventListener('abort', () =>
					reject(new Error('LOCKED'))
				)
			),
		]);
		return { result, archive: { entries, api: session.api, key, close } };
	} catch (error) {
		signal.removeEventListener('abort', close);
		close();
		throw error;
	}
}

/// The plaintext of attachment `a` of `archive`, verified whole and of the
/// size its payload entry names.
async function openArchived(archive: ImportArchive, a: ExportAttachmentJs) {
	const entry = archive.entries.get(attachmentEntry(a.id));
	if (!entry) throw new Error('IMPORT_FORMAT');
	const parts = await openStream(
		archive.api,
		archive.key,
		a.id,
		entry.stream()
	);
	const file = new Blob(parts, { type: a.mime });
	if (file.size !== a.size) throw new Error('DECRYPT_FAILED');
	return file;
}

/// Unencrypted; no trash, no history.
export async function exportCsvFile(signal: AbortSignal, vaultIds: string[]) {
	const payload = await buildPayload(
		{ history: false, trashed: false, vaultIds },
		signal
	);
	const csv = await inImportWorker(signal, (w) => w.exportCsv(payload));
	if (signal.aborted) throw new Error('LOCKED');
	await reportExport();
	download(`wirevault-export-${today()}.csv`, csv, 'text/csv');
}

/// A batch failed: the earlier ones are stored and a second import would
/// duplicate them.
export class ImportBatchError extends Error {
	constructor(
		readonly batches: number,
		readonly total: number,
		readonly items: number,
		readonly reason: unknown
	) {
		super('IMPORT_BATCH');
	}
}

export type ImportProgress = {
	phase: 'seal' | 'send' | 'files';
	done: number;
	total: number;
};
export type ImportOutcome = {
	items: number;
	folders: number;
	warnings: ImportWarningJs[];
};

/// Seals the result under new ids and keys and sends it in batches of at most
/// 100 items and 6 MiB. An item over 6 MiB goes alone; over the body limit it
/// loses its oldest history versions until it fits.
export async function runImport(
	result: ImportResultJs,
	signal: AbortSignal,
	onProgress: (progress: ImportProgress) => void,
	// A vault with `write`; default: the first private one.
	target?: string,
	// The container of the items' attachments, if they came in one.
	archive?: ImportArchive
): Promise<ImportOutcome> {
	const store = useItemsStore();
	const ctx = store.transferContext();
	const guard = guardOf(ctx.alive, signal);
	const vaultId = targetVault(store.vaults, target);
	if (!vaultId || ctx.dataKey === undefined)
		throw new Error('VAULT_NOT_FOUND');
	// Open, but without a write key: a rotation runs and this device has no
	// verified link to the new key.
	if (!ctx.vaultKeys.has(vaultId))
		throw new Error(
			store.vaults.find((v) => v.id === vaultId)?.rotating
				? 'ROTATION_KEY_MISSING'
				: 'VAULT_NOT_FOUND'
		);
	const vk = ctx.vaultKeys.get(vaultId)!;
	const dataKey = ctx.dataKey;
	const warnings = [...result.warnings];
	const warn = (rowOrIndex: number, code: string, detail = '') =>
		warnings.push({ rowOrIndex, code, detail });

	// Folders by path: reuse what exists, create the rest, parents first.
	const folderIds = new Map<string, string>();
	async function folderOf(path: string | null) {
		let parent: string | null = null;
		let walked = '';
		for (const raw of (path ?? '').split('/')) {
			const name = raw.trim().slice(0, MAX_FOLDER_NAME);
			if (!name) continue;
			walked += '/' + name;
			let id: string | undefined =
				folderIds.get(walked) ??
				store.folders.find(
					(f) => f.parentId === parent && f.name === name
				)?.id;
			if (!id) {
				guard();
				id = (await store.createFolder(name, parent)).id;
			}
			folderIds.set(walked, id);
			parent = id;
		}
		return parent;
	}
	for (const path of result.folders) await folderOf(path);

	const sealed: {
		entry: ImportItem;
		index: number;
		files: ExportAttachmentJs[];
		// Files of a 1PUX or KDBX entry, in memory.
		loose: ImportedFileJs[];
	}[] = [];
	for (const [index, imported] of result.items.entries()) {
		guard();
		onProgress({ phase: 'seal', done: index, total: result.items.length });
		const id = uuidv7();
		const key = await cryptoApi.newSymmetricKey();
		try {
			const seal = (item: ItemJs) =>
				cryptoApi.sealItem(key, id, FIRST_VERSION, clean(item));
			const item = clean(imported.item);
			if (item.title === '')
				item.title = i18n.global.t('transfer.untitled');
			const kept = imported.history.slice(-MAX_HISTORY);
			if (kept.length < imported.history.length)
				warn(index, 'HISTORY_TRUNCATED');
			const entry: ImportItem = {
				id,
				itemKey: await cryptoApi.sealItemKey(
					vk.handle,
					key,
					vaultId,
					vk.version
				),
				itemKeyVersion: FIRST_VERSION,
				vaultKeyVersion: vk.version,
				schemaVersion: SCHEMA_VERSION,
				data: await seal(item),
			};
			if (imported.trashed) entry.trashed = true;
			if (kept.length)
				entry.history = await Promise.all(
					kept.map(async (h) => ({
						data: await seal(h),
						schemaVersion: SCHEMA_VERSION,
						itemKeyVersion: FIRST_VERSION,
					}))
				);
			const folderId = await folderOf(imported.folder);
			const meta = (tags: string[]) => ({
				folderId,
				tags,
				favorite: imported.favorite,
				lastUsedAt: null,
			});
			const tags = imported.tags
				.filter((t) => t.length <= 64)
				.slice(0, 50);
			const sealMeta = (list: string[]) =>
				cryptoApi.sealUserData(
					dataKey,
					'item-meta',
					ctx.userId,
					id,
					meta(list)
				);
			let sealedMeta = await sealMeta(tags);
			// The server caps a sealed meta at 4096 characters.
			if (sealedMeta.length > 4096) sealedMeta = await sealMeta([]);
			entry.meta = sealedMeta;
			sealed.push({
				entry,
				index,
				files: imported.attachments ?? [],
				loose: imported.files ?? [],
			});
		} finally {
			void cryptoApi.releaseKey(key).catch(() => {});
		}
	}

	// Plan the batches.
	const sizeOf = (e: ImportItem) => JSON.stringify(e).length;
	const batches: ImportItem[][] = [];
	let current: ImportItem[] = [];
	let currentBytes = 0;
	const flush = () => {
		if (current.length) batches.push(current);
		current = [];
		currentBytes = 0;
	};
	for (const { entry, index } of sealed) {
		let size = sizeOf(entry);
		if (size > BODY_BYTES && entry.history?.length) {
			while (entry.history.length && size > BODY_BYTES) {
				entry.history.shift();
				size = sizeOf(entry);
			}
			warn(index, 'HISTORY_TRUNCATED');
		}
		if (size > BODY_BYTES) {
			warn(index, 'ITEM_TOO_LARGE');
			continue;
		}
		if (size > BATCH_BYTES) {
			flush();
			batches.push([entry]);
		} else {
			if (
				current.length >= BATCH_ITEMS ||
				currentBytes + size > BATCH_BYTES
			)
				flush();
			current.push(entry);
			currentBytes += size;
		}
	}
	flush();

	const byId = new Map(sealed.map((s) => [s.entry.id, s]));
	// Saved items with attachments to upload afterwards.
	const withFiles: typeof sealed = [];
	let savedItems = 0;
	for (const [done, batch] of batches.entries()) {
		guard();
		onProgress({ phase: 'send', done, total: batches.length });
		try {
			await useVaultStore().withProof(() =>
				api.importItems(vaultId, batch)
			);
		} catch (reason) {
			throw new ImportBatchError(
				done,
				batches.length,
				savedItems,
				reason
			);
		}
		savedItems += batch.length;
		withFiles.push(
			...batch
				.map((e) => byId.get(e.id)!)
				.filter((s) => (archive && s.files.length) || s.loose.length)
		);
	}
	guard();
	// Show the new items; the result is stored either way.
	await store.load().catch(() => {});
	// The attachments go to their items one by one; one that fails (too large,
	// over the quota, damaged) is counted, the rest go on. One larger than
	// this server takes is not even opened.
	const limit = withFiles.length
		? await attachmentLimit().catch(() => undefined)
		: undefined;
	const total = withFiles.reduce(
		(n, s) => n + (archive ? s.files.length : 0) + s.loose.length,
		0
	);
	let done = 0;
	const step = () => onProgress({ phase: 'files', done: ++done, total });
	onProgress({ phase: 'files', done, total });
	for (const { entry, index, files, loose } of withFiles) {
		if (archive)
			for (const a of files) {
				guard();
				if (limit !== undefined && a.size > limit) {
					warn(index, 'ATTACHMENT_NOT_IMPORTED');
					step();
					continue;
				}
				try {
					await store.uploadAttachment(
						entry.id,
						await openArchived(archive, a),
						a.name
					);
				} catch (error) {
					if ((error as Error)?.message === 'LOCKED') throw error;
					warn(index, 'ATTACHMENT_NOT_IMPORTED');
				}
				step();
			}
		for (const [n, f] of loose.entries()) {
			guard();
			const name = safeFileName(f.name);
			if (n >= MAX_ATTACHMENTS)
				warn(index, 'ATTACHMENT_NOT_IMPORTED', name);
			else
				try {
					await store.uploadAttachment(
						entry.id,
						new Blob([f.data as Uint8Array<ArrayBuffer>], {
							type: guessMime(name),
						}),
						name
					);
				} catch (error) {
					if ((error as Error)?.message === 'LOCKED') throw error;
					// Too large for this server, over a quota, refused.
					warn(
						index,
						(error as Error)?.message === 'ATTACHMENT_TOO_LARGE'
							? 'ATTACHMENT_TOO_LARGE'
							: 'ATTACHMENT_NOT_IMPORTED',
						name
					);
				}
			step();
		}
	}
	return { items: savedItems, folders: folderIds.size, warnings };
}
