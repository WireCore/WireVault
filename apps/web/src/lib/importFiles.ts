/// Helpers for files that come out of a 1PUX or KDBX import (`ImportedFileJs`).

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
