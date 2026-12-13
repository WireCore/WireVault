import { createApp } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { RouterHistory } from 'vue-router';
import { appHostKey } from '@web/host';
import App from './App.vue';
import { createDesktopHost } from './host';
import { i18n } from './i18n';
import { createDesktopRouter } from './router';

/// The app as main.ts mounts it: the web app's stores and pages with the
/// desktop's router and host.
export function createDesktopApp(history?: RouterHistory) {
	const pinia = createPinia();
	// The router watches the vault store while it is created.
	setActivePinia(pinia);
	const router = createDesktopRouter(history);
	const app = createApp(App)
		.use(pinia)
		.use(i18n)
		.use(router)
		.provide(appHostKey, createDesktopHost());
	return { app, router };
}
