import { expect, test } from 'vitest';
import uiDe from '@wirevault/ui/locales/de.json';
import uiEn from '@wirevault/ui/locales/en.json';
import de from '../locales/de.json';
import en from '../locales/en.json';
import { i18n } from '../utils/i18n';

type Tree = { [key: string]: string | Tree };

// Every text as [path, value].
const texts = (tree: Tree, prefix = ''): [string, string][] =>
	Object.entries(tree).flatMap(([key, value]) =>
		typeof value === 'object'
			? texts(value, `${prefix}${key}.`)
			: [[`${prefix}${key}`, value]]
	);

test('the merge keeps every text of the shared components and of the extension', () => {
	for (const [locale, sources] of [
		['en', [uiEn, en]],
		['de', [uiDe, de]],
	] as [string, Tree[]][]) {
		const kept = new Map(texts(i18n.global.getLocaleMessage<Tree>(locale)));
		for (const source of sources)
			for (const [path, value] of texts(source))
				expect(kept.get(path), path).toBe(value);
	}
});
