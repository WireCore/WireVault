import { registerLocale } from '@wirecore/wirelayer-vue';
import { de } from '@wirecore/wirelayer-vue/locales/de';
import { fetch } from '@tauri-apps/plugin-http';
import { createWorkerClient } from '@wirevault/client/crypto/workerClient';
import { startFolderConversion } from '@wirevault/client/lib/convertFolders';
import CryptoWorker from './crypto.worker.ts?worker';
import { colorMode, setColorMode } from '@web/lib/colorMode';
import ImportWorker from '@web/crypto/import.worker.ts?worker';
import { startAgent } from './agent/agentStore';
import { startBiometric } from './biometric/biometric';
import { createDesktopApp } from './app';
import { startIpc } from './ipc/ipcStore';
import { startAutoLock } from './autoLock';
import { copyThroughRust } from './clipboard';
import { startReminders } from './reminders';
import { startTrayTexts } from './tray';
import { startClient } from './client';
import { onTrayLock } from './host';
import { offlineFetch, typeErrors } from './offline';
import { restore, withAgent } from './session';
import { checkForUpdates } from './updates';
import './style.css';

setColorMode(colorMode());
registerLocale('de', de);

// Requests go through Rust (HTTP plugin), so the server needs no CORS; its
// scope allows only the connected server's origin. Unreachable, the
// account's offline copy answers the reads.
startClient({
	fetch: offlineFetch(withAgent(typeErrors(fetch))),
	createCryptoBackend: () => createWorkerClient(new CryptoWorker()),
	createImportWorker: () => new ImportWorker(),
});

copyThroughRust();

void restore().finally(() => {
	createDesktopApp().app.mount('#app');
	void onTrayLock();
	startTrayTexts();
	startAutoLock();
	startReminders();
	startFolderConversion();
	void startAgent();
	void startIpc();
	void startBiometric();
	void checkForUpdates();
});
