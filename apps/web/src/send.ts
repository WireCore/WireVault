import { createApp } from 'vue';
import { registerLocale } from '@wirecore/wirelayer-vue';
import { de } from '@wirecore/wirelayer-vue/locales/de';
import {
	createCryptoApi,
	type CryptoBackend,
} from '@wirevault/client/crypto/cryptoApi';
import { createWorkerClient } from '@wirevault/client/crypto/workerClient';
import { takeFragmentKey } from '@wirevault/client/lib/sendApi';
import SendPage from './send/SendPage.vue';
import './style.css';

// The public Send and request pages (`send.html`, served for `/s/:id` and
// `/r/:id`): no router, store, session or vault code. The fragment's key
// leaves the address bar before anything else runs.
const key = takeFragmentKey();
const [, kind, id] = /^\/([sr])\/([^/]+)\/?$/.exec(location.pathname) ?? [];

registerLocale('de', de);

// Its own small worker; it starts with the first crypto call.
let call: CryptoBackend | undefined;
const crypto = createCryptoApi((request) => {
	call ??= createWorkerClient(
		new Worker(new URL('./crypto/send.worker.ts', import.meta.url), {
			type: 'module',
		})
	);
	return call(request);
});

createApp(SendPage, {
	kind,
	id: id ?? '',
	linkKey: key,
	crypto,
}).mount('#app');
