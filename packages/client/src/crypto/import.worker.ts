import init, {
	detectImport,
	exportCsv,
	importFile,
	sealExport,
	type CsvMappingJs,
	type ExportPayloadJs,
} from '@wirevault/core-wasm';
import { csvPreview } from './csvPreview';

// A disposable worker: the page terminates it after one step, so the wasm
// memory (file, parsed items, Argon2id, export plaintext) goes away. It never
// holds key handles.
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
