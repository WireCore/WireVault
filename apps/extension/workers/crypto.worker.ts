import { startCryptoWorker } from '@wirevault/client/crypto/crypto.worker';
import { extras } from '../utils/extras';

// The popup's crypto worker (unlocking runs Argon2id): the client's requests
// plus the extension's. One `core_bg.wasm` in the extension's root.
startCryptoWorker(new URL('/core_bg.wasm', self.location.href).href, extras);
