import { createI18n } from 'vue-i18n';
import en from './locales/en.json';
import de from './locales/de.json';

// English is the source; German follows the browser language.
export const i18n = createI18n({
	legacy: false,
	locale: navigator.language.startsWith('de') ? 'de' : 'en',
	fallbackLocale: 'en',
	messages: { en, de },
});
