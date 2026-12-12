import { expect, test } from 'vitest';
import { assertTestDatabase } from './helpers/testDatabase';

test('integration tests run only against a *_test database', () => {
	const at = (db: string) => `mysql://u:p@wirevault_db:3306/${db}`;
	expect(() => assertTestDatabase(at('wirevault_test'))).not.toThrow();
	expect(() => assertTestDatabase(at('other_test'))).not.toThrow();
	for (const url of [
		at('wirevault'),
		at('wirevault_test_copy'),
		at('test'),
		at(''),
		'not a url',
		undefined,
	])
		expect(() => assertTestDatabase(url), String(url)).toThrow('_test');
});
