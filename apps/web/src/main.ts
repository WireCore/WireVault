import { createApp } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { registerLocale } from '@wirecore/wirelayer-vue';
import { de } from '@wirecore/wirelayer-vue/locales/de';
import App from './App.vue';
import { i18n } from './i18n';
import { createAppRouter } from './router';
import {
	setTwoFactorRequiredHandler,
	setUnauthenticatedHandler,
} from './lib/http';
import { useSessionStore } from './stores/session';
import { useVaultStore } from './stores/vault';
import './style.css';

// WireLayer's own texts (Close, Loading …) in German.
registerLocale('de', de);

const pinia = createPinia();
// The router watches the vault store while it is created, before the app is.
setActivePinia(pinia);
const router = createAppRouter();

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
setUnauthenticatedHandler(() => void expire());

// Any 403 A-2FA: set up a second factor, then go on to where the user was.
setTwoFactorRequiredHandler(() => {
	const current = router.currentRoute.value;
	if (current.name === 'two-factor-setup') return;
	void router.push({
		name: 'two-factor-setup',
		query: { to: current.fullPath },
	});
});

createApp(App).use(pinia).use(i18n).use(router).mount('#app');
