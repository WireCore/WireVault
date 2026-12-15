import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';
import { startSendWorker } from '@wirevault/client/crypto/send.worker';

startSendWorker(wasmUrl);
