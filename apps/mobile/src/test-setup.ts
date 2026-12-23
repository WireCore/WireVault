import { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';

type Params = (string | number | null | Uint8Array)[];

// expo-sqlite's API over an in-memory Node SQLite database: the SQL of
// src/lib/storage.ts runs for real.
vi.mock('expo-sqlite', () => ({
	openDatabaseSync: () => {
		const db = new DatabaseSync(':memory:');
		const sync = {
			execSync: (sql: string) => db.exec(sql),
			runSync: (sql: string, params: Params) =>
				db.prepare(sql).run(...params),
			getFirstSync: (sql: string, params: Params) =>
				db.prepare(sql).get(...params) ?? null,
			getAllSync: (sql: string, params: Params) =>
				db.prepare(sql).all(...params),
		};
		return {
			...sync,
			runAsync: async (sql: string, params: Params) =>
				sync.runSync(sql, params),
			getFirstAsync: async (sql: string, params: Params) =>
				sync.getFirstSync(sql, params),
			getAllAsync: async (sql: string, params: Params) =>
				sync.getAllSync(sql, params),
		};
	},
}));
