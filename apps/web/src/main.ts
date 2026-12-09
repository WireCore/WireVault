import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { registerLocale } from '@wirecore/wirelayer-vue';
import { de } from '@wirecore/wirelayer-vue/locales/de';
import App from './App.vue';
import { i18n } from './i18n';
import { createAppRouter } from './router';
import './style.css';

// WireLayer's own texts (Close, Loading …) in German.
registerLocale('de', de);

createApp(App)
	.use(createPinia())
	.use(i18n)
	.use(createAppRouter())
	.mount('#app');
