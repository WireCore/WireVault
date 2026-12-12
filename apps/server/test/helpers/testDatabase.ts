/// Integration tests empty tables: they may only ever run against a database
/// whose name ends in `_test` (`npm run test:int` sets `wirevault_test`).
/// Throws for anything else, a missing URL included.
export function assertTestDatabase(url: string | undefined) {
	let name = '';
	try {
		name = new URL(url ?? '').pathname.slice(1);
	} catch {
		// Not a URL: refused below.
	}
	if (!name.endsWith('_test'))
		throw new Error(
			`Integration tests need a database ending in _test, not "${name}": run npm run test:int`
		);
}
