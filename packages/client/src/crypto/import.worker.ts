import init, {
	detectImport,
	exportCsv,
	importExportWithKey,
	importFile,
	newExportKey,
	openExportKey,
	sealExport,
	sealExportWithKey,
	type CsvMappingJs,
	type ExportPayloadJs,
} from '@wirevault/core-wasm';
import { csvPreview } from './csvPreview';
import { fileStreamHandlers } from './fileStreams';

// A disposable worker: the page terminates it after use, so the wasm memory
// (file, parsed items, Argon2id, export plaintext) goes away. The only key
// it holds is an export's (a container with attachments), with the block
// streams under it.
const handlers = {
	detectImport: (file: Uint8Array) => detectImport(file),
	importFile: (
		file: Uint8Array,
		options: { password?: string; mapping?: CsvMappingJs }
	) => importFile(file, options),
	previewCsv: csvPreview,
	sealExport: (password: string, payload: ExportPayloadJs) =>
		sealExport(password, payload),
	exportCsv: (payload: ExportPayloadJs) => exportCsv(payload),
	newExportKey,
	sealExportWithKey,
	openExportKey,
	importExportWithKey,
	...fileStreamHandlers,
} as Record<string, (...args: never[]) => unknown>;

/// Runs this worker's message loop; `wasmUrl` as in `startCryptoWorker`.
export function startImportWorker(wasmUrl: string) {
	const ready = init(wasmUrl);

	self.onmessage = async (
		event: MessageEvent<{ id: number; type: string; args: unknown[] }>
	) => {
		const message = event.data;
		const reply = (answer: object) =>
			(self as unknown as Worker).postMessage({
				id: message.id,
				...answer,
			});
		try {
			await ready;
			const handler = Object.hasOwn(handlers, message.type)
				? handlers[message.type]
				: undefined;
			if (!handler) throw new Error('unknown request ' + message.type);
			reply({ result: handler(...(message.args as never[])) });
		} catch (error) {
			reply({
				error: error instanceof Error ? error.message : String(error),
				// IMPORT_FORMAT carries the failing row.
				row: (error as { row?: unknown })?.row,
			});
		}
	};
}
