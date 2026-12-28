import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';
import { startCryptoWorker } from '@wirevault/client/crypto/crypto.worker';
// The one place where the web app moves a secret key out of WASM and back in:
// the account key that a reload hands to the next page (lib/handover.ts).
// eslint-disable-next-line no-restricted-syntax
import { unsafeExportKey, unsafeKeyHandle } from '@wirevault/core-wasm';

startCryptoWorker(wasmUrl, {
	exportKey: unsafeExportKey,
	importKey: unsafeKeyHandle,
});
