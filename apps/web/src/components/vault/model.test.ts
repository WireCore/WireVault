import { expect, test } from 'vitest';
import { folderOptions } from './model';

test('folderOptions stops at a folder cycle instead of recursing forever', () => {
	const options = folderOptions([
		{ id: 'a', parentId: 'b', name: 'A', revision: 1 },
		{ id: 'b', parentId: 'a', name: 'B', revision: 1 },
	]);
	expect(options.map((o) => o.label).sort()).toEqual(['A / B', 'B / A']);
});
