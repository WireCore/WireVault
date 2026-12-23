import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import {
	FileBlockReader,
	detectImport,
	exportCsv,
	exportSshKey,
	generateSshKey,
	importExportWithKey,
	importFile,
	importSshKey,
	initSync,
	lockAll,
	newExportKey,
	newItem,
	openExport,
	openExportKey,
	sealExport,
	sealExportWithKey,
	validateItem,
	type ExportPayloadJs,
	type ItemJs,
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

test('importFile reads 1PUX and KDBX with a key file; files come as bytes', () => {
	expect(detectImport(fixture('onepux.1pux')).kind).toBe('onePux');
	expect(detectImport(fixture('kdbx4-aes-argon2d.kdbx')).kind).toBe('kdbx');
	const kdbx = importFile(fixture('kdbx4-chacha20-argon2id-keyfile.kdbx'), {
		password: 'correct horse',
		keyFile: fixture('kdbx4-keyfile-v2.keyx'),
	});
	const gitlab = kdbx.items.find((i) => i.item.title === 'GitLab')!;
	expect(gitlab.files).toEqual([
		{
			name: 'readme.txt',
			mime: 'application/octet-stream',
			data: new TextEncoder().encode('readme bytes'),
		},
	]);
	expect(gitlab.files![0].data).toBeInstanceOf(Uint8Array);
	const pux = importFile(fixture('onepux.1pux'), { maxAttachmentBytes: 11 });
	for (const i of pux.items) validateItem(i.item);
	expect(
		pux.warnings.filter((w) => w.code === 'ATTACHMENT_TOO_LARGE')
	).toHaveLength(1);
	expect(
		thrown(() =>
			importFile(fixture('kdbx4-aes-argon2d.kdbx'), { password: 'nope' })
		).message
	).toBe('DECRYPT_FAILED');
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

const BIG = 9007199254740993n; // 2^53 + 1, not representable as a JS number
const enc = (s: string) => new TextEncoder().encode(s);

test('item parity: valueless field and unknown keys survive export and import', () => {
	const p = payload();
	const item = p.items[0].item as ItemJs & Record<string, unknown>;
	const section = item.sections[0] as (typeof item.sections)[0] &
		Record<string, unknown>;
	item.futureKey = { n: [1, 'x', null] };
	section.futureSection = 'keep';
	section.fields.push({
		id: 'nv',
		type: 'futuretype',
		role: null,
		label: null,
		futureField: true,
	});
	(section.fields[0] as Record<string, unknown>).futureField = 7;
	p.items[0].trashed = false;
	const file = sealExport('pw', p);
	expect(openExport('pw', enc(file))).toEqual(p);
	const r = importFile(enc(file), { password: 'pw' });
	expect(r.items[0].item).toEqual(item);
	expect('value' in r.items[0].item.sections[0].fields.at(-1)!).toBe(false);
});

test('big integer in an extra key: sealed exactly, reading it back fails with a stable code', () => {
	const p = payload();
	(p.items[0].item as Record<string, unknown>).big = BIG;
	// A BigInt is the only way to hand 2^53 + 1 to wasm; serde_json keeps it as u64.
	const file = enc(sealExport('pw', p));
	expect(thrown(() => openExport('pw', file)).message).toBe('EXPORT_INVALID');
	expect(thrown(() => importFile(file, { password: 'pw' })).message).toBe(
		'IMPORT_FORMAT'
	);
});

test('bitwarden json with a number above 2^53 as field value is kept as its exact text', () => {
	const json =
		'{"encrypted":false,"folders":[],"items":[{"id":"i","type":1,"name":"n","login":{"username":"u"},' +
		'"fields":[{"name":"Big","value":9007199254740993,"type":0}]}]}';
	// Scalars are kept as raw JSON text, so the number is never rounded.
	const r = importFile(enc(json), {});
	const big = r.items[0].item.sections[0].fields.find(
		(f) => f.label === 'Big'
	);
	expect(big?.value).toBe('9007199254740993');
	expect(JSON.stringify(r)).not.toContain('9007199254740992');
});

test('an export with attachments: the vector opens with its key, and a new key seals a file its password opens', () => {
	const v = JSON.parse(
		readFileSync(
			new URL(
				'../../../crates/core/tests/vectors/export-attachment.json',
				import.meta.url
			),
			'utf8'
		)
	) as {
		password: string;
		file: string;
		payload: ExportPayloadJs;
		attachment: { id: string; stream_hex: string; plaintext_hex: string };
	};
	const file = new TextEncoder().encode(v.file);
	const key = openExportKey(v.password, file);
	const result = importExportWithKey(key, file);
	expect(result.items[0].attachments).toEqual(v.payload.items[0].attachments);
	const reader = new FileBlockReader(key, 'attachment', v.attachment.id);
	const plain = reader.push(Buffer.from(v.attachment.stream_hex, 'hex'));
	reader.finish();
	reader.free();
	expect(Buffer.from(plain).toString('hex')).toBe(v.attachment.plaintext_hex);

	const own = newExportKey('another password');
	const sealed = sealExportWithKey(own, v.payload);
	expect(
		openExport('another password', new TextEncoder().encode(sealed))
	).toEqual(v.payload);
	lockAll();
	expect(() => sealExportWithKey(own, v.payload)).toThrow(
		'UNKNOWN_KEY_HANDLE'
	);
});
