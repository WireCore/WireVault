import uiEn from '@wirevault/ui/locales/en.json';
import uiDe from '@wirevault/ui/locales/de.json';
import webEn from './en.json';
import webDe from './de.json';

type Tree = { [key: string]: string | Tree };

// Nested objects merge; the two files share no text.
function merge(a: Tree, b: Tree): Tree {
	const out = new Map(Object.entries(a));
	for (const [key, value] of Object.entries(b)) {
		const prev = out.get(key);
		out.set(
			key,
			typeof prev === 'object' && typeof value === 'object'
				? merge(prev, value)
				: value
		);
	}
	return Object.fromEntries(out);
}

// The texts of the shared components (@wirevault/ui) plus the web app's.
export const en = merge(uiEn, webEn) as typeof uiEn & typeof webEn;
export const de = merge(uiDe, webDe) as typeof uiDe & typeof webDe;
