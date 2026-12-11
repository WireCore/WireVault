import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';
import { startImportWorker } from '@wirevault/client/crypto/import.worker';

startImportWorker(wasmUrl);
