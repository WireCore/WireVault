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

/// Every row of every table of the e2e database as JSON, for the
/// zero-knowledge check. Binary columns are read as latin1 text, so a
/// plaintext marker inside them would show up as a substring.
export async function dumpAllRows(): Promise<string> {
	assertE2eDatabase();
	const { createConnection } = await import('mariadb');
	const url = new URL(process.env.DATABASE_URL as string);
	const connection = await createConnection({
		host: url.hostname,
		port: Number(url.port || 3306),
		user: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password),
		database: url.pathname.slice(1),
		bigIntAsNumber: true,
	});
	try {
		const tables =
			await connection.query<Record<string, string>[]>('SHOW TABLES');
		const dump = new Map<string, unknown[]>();
		for (const row of tables) {
			const name = Object.values(row)[0];
			const rows = await connection.query<Record<string, unknown>[]>(
				`SELECT * FROM \`${name}\``
			);
			dump.set(
				name,
				rows.map((r) =>
					Object.fromEntries(
						Object.entries(r).map(([k, v]) => [
							k,
							Buffer.isBuffer(v) ? v.toString('latin1') : v,
						])
					)
				)
			);
		}
		return JSON.stringify(Object.fromEntries(dump));
	} finally {
		await connection.end();
	}
}
