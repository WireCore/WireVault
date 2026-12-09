/// The first `rows` data rows of a CSV file (RFC 4180: quotes, doubled quotes,
/// line breaks inside quotes), without the header. For the column mapping only;
/// the core does the real parsing.
export function csvPreview(
	file: Uint8Array,
	delimiter: string,
	rows: number
): string[][] {
	// The decoder drops a UTF-8 BOM.
	const text = new TextDecoder().decode(file);
	const out: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	const endRow = () => {
		row.push(cell);
		cell = '';
		// An empty line is no row.
		if (row.length > 1 || row[0] !== '') out.push(row);
		row = [];
	};
	for (let i = 0; i < text.length && out.length <= rows; i++) {
		const c = text.charAt(i);
		if (quoted) {
			if (c !== '"') cell += c;
			else if (text[i + 1] === '"') cell += text[i++];
			else quoted = false;
		} else if (c === '"') quoted = true;
		else if (c === delimiter) {
			row.push(cell);
			cell = '';
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && text[i + 1] === '\n') i++;
			endRow();
		} else cell += c;
	}
	if (out.length <= rows && (cell !== '' || row.length)) endRow();
	return out.slice(1, rows + 1);
}
