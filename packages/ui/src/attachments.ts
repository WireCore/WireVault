import { SAFE_MIMES } from '@wirevault/client/lib/fileName';

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];

/// `bytes` as "512 byte", "1.5 MB" in `locale` (steps of 1024).
export function formatBytes(bytes: number, locale: string) {
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < UNITS.length - 1) {
		value /= 1024;
		unit++;
	}
	return new Intl.NumberFormat(locale, {
		style: 'unit',
		// eslint-disable-next-line security/detect-object-injection -- a fixed index
		unit: UNITS[unit],
		unitDisplay: 'short',
		maximumFractionDigits: unit ? 1 : 0,
	}).format(value);
}

// Previews are held in memory whole.
const PREVIEW_MAX = 10 * 1024 * 1024;

/// What an attachment of type `mime` and `size` bytes may be previewed as
/// in the page, if anything.
export function previewKind(mime: string, size: number | null) {
	if (size === null || size > PREVIEW_MAX) return null;
	if (!SAFE_MIMES.includes(mime)) return null;
	return mime.startsWith('image/') ? 'image' : 'text';
}
