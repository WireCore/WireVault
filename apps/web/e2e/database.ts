/// The e2e run empties its database (`prisma migrate reset`). In the dev
/// container `DATABASE_URL` points at the dev database, so refuse anything
/// whose name does not end in `_e2e`.
export function assertE2eDatabase(url = process.env.DATABASE_URL) {
	let name = '';
	try {
		name = new URL(url ?? '').pathname.replace(/^\//, '');
	} catch {
		// Unparsable counts as wrong.
	}
	if (!name.endsWith('_e2e')) {
		throw new Error(
			`Refusing to reset the database "${name}": the e2e run only touches a database whose name ends in _e2e (run it in the wirevault_e2e container).`
		);
	}
}
