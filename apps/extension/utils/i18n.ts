import { createI18n } from 'vue-i18n';
import uiDe from '@wirevault/ui/locales/de.json';
import uiEn from '@wirevault/ui/locales/en.json';
import de from '../locales/de.json';
import en from '../locales/en.json';

// The texts of the shared components (@wirevault/ui) plus the extension's;
// they share only the `vault` group.
export const i18n = createI18n({
	legacy: false,
	locale: navigator.language.startsWith('de') ? 'de' : 'en',
	fallbackLocale: 'en',
	messages: {
		en: { ...uiEn, ...en, vault: { ...uiEn.vault, ...en.vault } },
		de: { ...uiDe, ...de, vault: { ...uiDe.vault, ...de.vault } },
	},
});
