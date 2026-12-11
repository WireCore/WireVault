import { createApp } from 'vue';
import { createI18n } from 'vue-i18n';
import './style.css';
import App from './App.vue';
import de from '@@/locales/de.json';
import en from '@@/locales/en.json';

createApp(App)
	.use(
		createI18n({
			legacy: false,
			locale: navigator.language.startsWith('de') ? 'de' : 'en',
			fallbackLocale: 'en',
			messages: { en, de },
		})
	)
	.mount('#app');
