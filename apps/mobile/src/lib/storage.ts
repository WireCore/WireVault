import type { KeyValueStore } from '@wirevault/client';
import { openDatabaseSync } from 'expo-sqlite';

// The app's local data in SQLite: the client's key value store (the offline
// copy of the already encrypted server data, the pending queue) and the
// `localStorage` the client's stores read (auto-lock minutes, recovery
// fingerprint). Nothing secret: the account key never goes here.
const db = openDatabaseSync('wirevault.db');
// BLOB affinity keeps each value's type: text comes back as text, bytes as
// bytes.
db.execSync(
	'CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value BLOB NOT NULL);' +
		'CREATE TABLE IF NOT EXISTS local (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);'
);

export const keyValueStore: KeyValueStore = {
	get: async (key) =>
		(
			await db.getFirstAsync<{ value: Uint8Array | string }>(
				'SELECT value FROM kv WHERE key = ?',
				[key]
			)
		)?.value,
	set: async (key, value) => {
		await db.runAsync(
			'INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)',
			[key, value]
		);
	},
	delete: async (key) => {
		await db.runAsync('DELETE FROM kv WHERE key = ?', [key]);
	},
	// substr and length both count characters, so any prefix matches exactly
	// (LIKE would treat % and _ as wildcards).
	keys: async (prefix) =>
		(
			await db.getAllAsync<{ key: string }>(
				'SELECT key FROM kv WHERE substr(key, 1, length(?)) = ?',
				[prefix, prefix]
			)
		).map((row) => row.key),
};

// Settings of the device, not of an account: they survive `wipeLocal`.
// "Sperren beim Verlassen", "Darstellung" and "Sprache" (M-Einstellungen),
// and the client's auto-lock minutes (`stores/vault.ts`).
export const LOCK_ON_LEAVE = 'wirevault.lockOnLeave';
export const APPEARANCE = 'wirevault.appearance';
export const LANGUAGE = 'wirevault.language';
export const DEVICE_SETTINGS = [
	LOCK_ON_LEAVE,
	APPEARANCE,
	LANGUAGE,
	'wirevault.autoLockMinutes',
];

/// Deletes everything local (disconnect, another account): all of the key
/// value store and the `localStorage` entries but `keep`.
export function wipeLocal(keep: string[]) {
	db.runSync('DELETE FROM kv', []);
	db.runSync(
		`DELETE FROM local WHERE key NOT IN (${keep.map(() => '?').join(', ')})`,
		keep
	);
}

/// The part of `localStorage` the client uses, synchronous like the web's.
export const localStorageShim = {
	getItem: (key: string) =>
		db.getFirstSync<{ value: string }>(
			'SELECT value FROM local WHERE key = ?',
			[key]
		)?.value ?? null,
	setItem: (key: string, value: string) =>
		void db.runSync(
			'INSERT OR REPLACE INTO local (key, value) VALUES (?, ?)',
			[key, String(value)]
		),
	removeItem: (key: string) =>
		void db.runSync('DELETE FROM local WHERE key = ?', [key]),
};
