/// Longest name kept, in UTF-8 bytes (most file systems allow 255).
const MAX_BYTES = 255;
// Bidi controls, zero-width and other invisible format characters: they
// can show `a\u202Efdp.exe` as `aexe.pdf`.
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const utf8 = new TextEncoder();

/// A file name from outside (a Reverse Send submitter, an import, a
/// grantee's upload) made safe to show and save: no path, no invisible or
/// control characters, not `.`/`..`, at most 255 UTF-8 bytes (the
/// extension kept when it is short). Never empty: `fallback` instead.
export function safeFileName(raw: string, fallback = 'file'): string {
	const base = raw.split(/[\\/]/).pop() ?? '';
	const name = base.replace(INVISIBLE, '').replace(CONTROL, '_').trim();
	if (!name || name === '.' || name === '..') return fallback;
	if (utf8.encode(name).length <= MAX_BYTES) return name;
	const dot = name.lastIndexOf('.');
	const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
	let room = MAX_BYTES - utf8.encode(ext).length;
	let cut = '';
	for (const c of name.slice(0, name.length - ext.length)) {
		room -= utf8.encode(c).length;
		if (room < 0) break;
		cut += c;
	}
	return cut + ext;
}
