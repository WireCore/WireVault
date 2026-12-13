import { createApp } from 'vue';
import { registerLocale } from '@wirecore/wirelayer-vue';
import { de } from '@wirecore/wirelayer-vue/locales/de';
import { fetch } from '@tauri-apps/plugin-http';
import { createClient, type AuthClient } from '@wirevault/client';
import { createWorkerClient } from '@wirevault/client/crypto/workerClient';
import CryptoWorker from '@web/crypto/crypto.worker.ts?worker';
import App from './App.vue';
import { i18n } from './i18n';
import './style.css';

registerLocale('de', de);

// /api/auth refuses bearer tokens (PV-SVC): the app calls /api/v1 only.
const refused = () =>
	Promise.resolve({ data: null, error: { code: 'PV-SVC', status: 403 } });
const noAuth: AuthClient = {
	getSession: refused,
	signOut: refused,
	passkey: { listUserPasskeys: refused },
	organization: { create: refused },
};

// The server and its session come with connecting (T5). Requests go through
// Rust (HTTP plugin), so the server needs no CORS.
createClient({
	baseUrl: '',
	auth: { kind: 'bearer', token: () => null },
	onUnauthenticated: () => {},
	authClient: noAuth,
	translate: (key) => i18n.global.t(key),
	createCryptoBackend: () => createWorkerClient(new CryptoWorker()),
	fetch,
});

createApp(App).use(i18n).mount('#app');
