import de from './de.json';
import en from './en.json';

/// The texts of the public Send pages: German for a German browser, else
/// English. No vue-i18n, to keep the page small.
export const locale = navigator.language.startsWith('de') ? 'de' : 'en';
const texts: Record<string, string> = locale === 'de' ? de : en;

/// `key`'s text with `{name}` filled from `params`.
export const t = (
	key: keyof typeof en,
	params: Record<string, string | number> = {}
) =>
	// eslint-disable-next-line security/detect-object-injection -- a key of the JSON
	texts[key].replace(/\{(\w+)\}/g, (_, name: string) =>
		// eslint-disable-next-line security/detect-object-injection -- a placeholder name
		String(params[name] ?? '')
	);
