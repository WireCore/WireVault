/// Helpers for files that come out of a 1PUX or KDBX import (`ImportedFileJs`).

const MAX_NAME = 255;

/// A name the attachment upload takes: no path, no control characters, at
/// most 255 characters, never empty.
export function attachmentName(raw: string): string {
	const base = raw.split(/[\\/]/).pop() ?? '';
	// eslint-disable-next-line no-control-regex
	const clean = base.replace(/[\u0000-\u001f\u007f]/g, '_').trim();
	return [...clean].slice(0, MAX_NAME).join('') || 'file';
}

const MIME: Record<string, string> = {
	pdf: 'application/pdf',
	txt: 'text/plain',
	md: 'text/markdown',
	csv: 'text/csv',
	json: 'application/json',
	xml: 'application/xml',
	zip: 'application/zip',
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	svg: 'image/svg+xml',
	pem: 'application/x-pem-file',
	crt: 'application/x-x509-ca-cert',
	doc: 'application/msword',
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	xls: 'application/vnd.ms-excel',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/// The type for a file name from its extension; `application/octet-stream`
/// when unknown.
export const guessMime = (name: string): string =>
	MIME[name.split('.').pop()?.toLowerCase() ?? ''] ??
	'application/octet-stream';
