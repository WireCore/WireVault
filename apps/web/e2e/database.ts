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
	const connection = await connect();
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

/// A connection to the e2e database (any other is refused).
export async function connect() {
	assertE2eDatabase();
	const { createConnection } = await import('mariadb');
	const url = new URL(process.env.DATABASE_URL as string);
	return createConnection({
		host: url.hostname,
		port: Number(url.port || 3306),
		user: decodeURIComponent(url.username),
		password: decodeURIComponent(url.password),
		database: url.pathname.slice(1),
		bigIntAsNumber: true,
	});
}

/// The key versions of all grants on a vault: after a finished rotation only
/// the new one is left.
export async function grantVersions(vaultId: string): Promise<number[]> {
	const connection = await connect();
	try {
		const rows = await connection.query<{ keyVersion: number }[]>(
			'SELECT DISTINCT keyVersion FROM VaultGrant WHERE vaultId = ?',
			[vaultId]
		);
		return rows.map((r) => r.keyVersion);
	} finally {
		await connection.end();
	}
}

/// The rows of one query against the e2e database.
export async function query<T>(sql: string, values: unknown[] = []) {
	const connection = await connect();
	try {
		return await connection.query<T[]>(sql, values);
	} finally {
		await connection.end();
	}
}
