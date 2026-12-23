// Puts one offline change into the app's local database for the E2E of the
// account switch (no editing exists yet to make one). Works on a copy of the
// app's SQLite file; run.sh copies it out of and back into the app.
// Usage (container): node apps/mobile/e2e/pending.mjs <db file> <server> <userId>
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';

const [file, server, userId] = process.argv.slice(2);
const db = new DatabaseSync(file);
// As the client queues it (`kvItem`: JSON text); the id is a UUIDv7.
const entry = {
	id: '0190f6a0-0000-7000-8000-000000000000',
	kind: 'update',
	itemId: '0190f6a0-0000-7000-8000-000000000001',
	vaultId: '0190f6a0-0000-7000-8000-000000000002',
};
db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(
	`pending ${server} ${userId}`,
	JSON.stringify([entry])
);
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
db.close();
console.log(`pending change for ${userId}`);
