import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import {
	detectImport,
	exportCsv,
	exportSshKey,
	generateSshKey,
	importFile,
	importSshKey,
	initSync,
	newItem,
	openExport,
	sealExport,
	validateItem,
	type ExportPayloadJs,
} from '../pkg/core.js';

const fixtures = new URL(
	'../../../crates/core/tests/fixtures/import/',
	import.meta.url
);
const fixture = (name: string) =>
	new Uint8Array(readFileSync(new URL(name, fixtures)));

beforeAll(() => {
	initSync({
		module: readFileSync(new URL('../pkg/core_bg.wasm', import.meta.url)),
	});
});

const payload = (): ExportPayloadJs => {
	const item = newItem('login');
	const old = newItem('login');
	return {
		exportedAt: '2026-12-09T00:00:00Z',
		folders: [{ id: 'f1', parentId: null, name: 'Work' }],
		items: [
			{
				item,
				folderId: 'f1',
				tags: ['a'],
				favorite: true,
				trashed: true,
				createdAt: '2026-01-01T00:00:00Z',
				updatedAt: '2026-02-01T00:00:00Z',
				history: [{ item: old, createdAt: '2026-01-15T00:00:00Z' }],
			},
		],
	};
};

const thrown = (f: () => unknown) => {
	try {
		f();
	} catch (e) {
		return e as Error & { row?: number };
	}
	throw new Error('did not throw');
};

test('export roundtrip through wasm keeps history and trash', () => {
	const p = payload();
	const file = sealExport('pw-for-export', p);
	const back = openExport('pw-for-export', new TextEncoder().encode(file));
	expect(back).toEqual(p);
	expect(back.items[0].trashed).toBe(true);
	expect(back.items[0].history).toHaveLength(1);
	expect(exportCsv(p)).toContain('folder,favorite,type,name');
});

test('openExport with a wrong password → DECRYPT_FAILED', () => {
	const file = new TextEncoder().encode(sealExport('right', payload()));
	expect(() => openExport('wrong', file)).toThrow('DECRYPT_FAILED');
});

test('detectImport recognises every fixture format', () => {
	const kind = (n: string) => detectImport(fixture(n)).kind;
	expect(kind('bitwarden.json')).toBe('bitwardenJson');
	expect(kind('bitwarden.csv')).toBe('bitwardenCsv');
	expect(kind('chrome.csv')).toBe('chromeCsv');
	expect(kind('firefox.csv')).toBe('firefoxCsv');
	expect(kind('generic.csv')).toBe('genericCsv');
	expect(() => kind('utf16le.csv')).toThrow('IMPORT_ENCODING');
	const protectedJson = detectImport(fixture('bitwarden_protected.json'));
	expect(protectedJson).toEqual({
		kind: 'bitwardenJson',
		passwordProtected: true,
	});
	const wv = new TextEncoder().encode(sealExport('pw', payload()));
	expect(detectImport(wv).kind).toBe('wireVault');
});

test('importFile of a bitwarden fixture returns items that pass validateItem', () => {
	const r = importFile(fixture('bitwarden.json'), {});
	expect(r.items.length).toBeGreaterThan(0);
	for (const i of r.items) validateItem(i.item);
	expect(Array.isArray(r.warnings)).toBe(true);
});

test('importFile errors use stable codes, never serde text', () => {
	const bad = thrown(() => importFile(fixture('broken_quote.csv'), {}));
	expect(bad.message).toBe('IMPORT_FORMAT');
	expect(typeof bad.row).toBe('number');
	expect(
		thrown(() => importFile(new TextEncoder().encode('{"x":1}'), {}))
			.message
	).toBe('IMPORT_FORMAT');
	// wrong option shapes and foreign big integers must not leak serde text
	expect(
		thrown(() =>
			importFile(fixture('generic.csv'), {
				mapping: { title: 'x' },
			} as never)
		).message
	).toBe('IMPORT_FORMAT');
	expect(
		thrown(() =>
			importFile(fixture('generic.csv'), {
				mapping: { title: 10n ** 30n },
			} as never)
		).message
	).toBe('IMPORT_FORMAT');
	expect(thrown(() => sealExport('pw', { nope: 1 } as never)).message).toBe(
		'EXPORT_INVALID'
	);
});

test('exportSshKey roundtrips through importSshKey with the same fingerprint', () => {
	const key = generateSshKey('ed25519', 'me');
	for (const format of ['openssh', 'pkcs8'] as const) {
		const out = exportSshKey(key.privateOpenssh!, format, 'pp', 'me');
		const back = importSshKey(new TextEncoder().encode(out), 'pp');
		expect(back.fingerprintSha256).toBe(key.fingerprintSha256);
	}
	expect(
		exportSshKey(key.privateOpenssh!, 'ppk3', undefined, 'me')
	).toContain('PuTTY-User-Key-File-3');
	expect(
		thrown(() =>
			exportSshKey(key.privateOpenssh!, 'nope' as never, '', 'me')
		).message
	).toBe('SSH_EXPORT');
});
