import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createWorkerClient } from '@wirevault/client/crypto/workerClient';
import { i18n } from '@@/utils/i18n';
import { startClient } from '@@/utils/vault';
import './style.css';
import App from './App.vue';

// The popup's crypto runs in a worker: unlocking is Argon2id.
startClient(() =>
	createWorkerClient(
		new Worker(new URL('../../workers/crypto.worker.ts', import.meta.url), {
			type: 'module',
		})
	)
);
createApp(App).use(createPinia()).use(i18n).mount('#app');
