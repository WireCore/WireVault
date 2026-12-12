import { expect, test } from 'vitest';
import uiEn from '@wirevault/ui/locales/en.json';
import uiDe from '@wirevault/ui/locales/de.json';
import webEn from './en.json';
import webDe from './de.json';
import { de, en } from './index';

type Tree = { [key: string]: string | Tree };

// Every text as [path, value].
const texts = (tree: Tree, prefix = ''): [string, string][] =>
	Object.entries(tree).flatMap(([key, value]) =>
		typeof value === 'object'
			? texts(value, `${prefix}${key}.`)
			: [[`${prefix}${key}`, value]]
	);

test('the merge keeps every text of the shared components and of the web app', () => {
	for (const [merged, sources] of [
		[en, [uiEn, webEn]],
		[de, [uiDe, webDe]],
	] as [Tree, Tree[]][]) {
		const kept = new Map(texts(merged));
		for (const source of sources)
			for (const [path, value] of texts(source))
				expect(kept.get(path), path).toBe(value);
	}
});
