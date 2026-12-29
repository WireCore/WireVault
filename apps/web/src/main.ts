import { createApp } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { registerLocale } from '@wirecore/wirelayer-vue';
import { de } from '@wirecore/wirelayer-vue/locales/de';
import App from './App.vue';
import { i18n } from './i18n';
import { createAppRouter } from './router';
import { appHostKey, createWebHost } from './host';
import { createClient } from '@wirevault/client';
import { createWorkerClient } from '@wirevault/client/crypto/workerClient';
import { startFolderConversion } from '@wirevault/client/lib/convertFolders';
import { authClient } from './lib/authClient';
import { refuseStrayFiles } from './lib/fileDrop';
import { resume, startHandover } from './lib/handover';
import { useSessionStore } from '@wirevault/client/stores/session';
import { useVaultStore } from '@wirevault/client/stores/vault';
import './style.css';

// WireLayer's own texts (Close, Loading …) in German.
registerLocale('de', de);

// Before any store runs. Same origin: the server serves the app and the API.
createClient({
	baseUrl: '',
	auth: { kind: 'cookie' },
	onUnauthenticated: () => void expire(),
	// Any 403 A-2FA: set up a second factor, then go on to where the user was.
	onTwoFactorRequired: () => {
		const current = router.currentRoute.value;
		if (current.name === 'two-factor-setup') return;
		void router.push({
			name: 'two-factor-setup',
			query: { to: current.fullPath },
		});
	},
	authClient,
	translate: (key) => i18n.global.t(key),
	createCryptoBackend: () =>
		createWorkerClient(
			new Worker(new URL('./crypto/crypto.worker.ts', import.meta.url), {
				type: 'module',
			})
		),
	createImportWorker: () =>
		new Worker(new URL('./crypto/import.worker.ts', import.meta.url), {
			type: 'module',
		}),
});

const pinia = createPinia();
// The router watches the vault store while it is created, before the app is.
setActivePinia(pinia);
const router = createAppRouter(undefined, resume);
startHandover();
refuseStrayFiles();
startFolderConversion();

// Any 401: forget the session and the keys, then sign in again.
async function expire() {
	const vault = useVaultStore(pinia);
	try {
		await vault.lock();
	} finally {
		vault.reset();
		useSessionStore(pinia).user = null;
		await router.push({ name: 'login' });
	}
}

createApp(App)
	.use(pinia)
	.use(i18n)
	.use(router)
	.provide(appHostKey, createWebHost(router))
	.mount('#app');
