import { i18n } from '@web/i18n';
import en from './locales/en.json';
import de from './locales/de.json';

// The web app's texts plus the desktop app's own.
i18n.global.mergeLocaleMessage('en', en);
i18n.global.mergeLocaleMessage('de', de);

export { i18n };
