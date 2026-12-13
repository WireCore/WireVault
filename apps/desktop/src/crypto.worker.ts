import wasmUrl from '@wirevault/core-wasm/core_bg.wasm?url';
import { startCryptoWorker } from '@wirevault/client/crypto/crypto.worker';
// The desktop app moves the account key out of WASM once per approved
// unlock of the browser extension: Rust wraps it to the extension and wipes
// it (ipc/extension.ts). `importKey` takes a key handed to the app
// (`vault.unlockWithKey`).
// eslint-disable-next-line no-restricted-syntax
import { unsafeExportKey, unsafeKeyHandle } from '@wirevault/core-wasm';

// The web app's worker plus the two requests above.
startCryptoWorker(wasmUrl, {
	exportKey: unsafeExportKey,
	importKey: unsafeKeyHandle,
});
