import { expect, test } from 'vitest';
import { returnTo } from './returnTo';

test('only local paths are taken', () => {
	expect(returnTo({})).toBeUndefined();
	expect(returnTo({ to: '/invite/org/x' })).toBe('/invite/org/x');
	for (const to of [
		'//evil.test',
		'/\\evil.test',
		'/\\/evil',
		'https://x',
		'/a\nb',
		'/a\u0000b',
		'',
	])
		expect(returnTo({ to })).toBeUndefined();
});
