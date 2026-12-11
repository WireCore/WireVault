import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';
import { startCryptoWorker } from '@wirevault/client/crypto/crypto.worker';

startCryptoWorker(wasmUrl);
