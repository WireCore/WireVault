import { expect, test } from 'vitest';
import { assertE2eDatabase } from '../e2e/database';

test('only a database whose name ends in _e2e may be reset', () => {
	expect(() =>
		assertE2eDatabase('mysql://u:p@db:3306/wirevault_e2e')
	).not.toThrow();
	expect(() =>
		assertE2eDatabase(
			'mysql://u:p@db:3306/wirevault_e2e?connection_limit=5'
		)
	).not.toThrow();
	for (const url of [
		'mysql://wirevault:wirevault@wirevault_db:3306/wirevault',
		'mysql://u:p@db:3306/wirevault_test',
		'mysql://u:p@db:3306/e2e_wirevault',
		'mysql://u:p@db:3306/',
		'not a url',
		undefined,
	]) {
		expect(() => assertE2eDatabase(url), String(url)).toThrow(/_e2e/);
	}
});
