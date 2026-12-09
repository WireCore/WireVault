// Longest side that is scanned: a phone photo has millions of pixels more than
// a QR code needs.
const MAX_SIDE = 1600;

/// The text of the QR code in an image file, or null if there is none. The
/// pixels come from `createImageBitmap` and a canvas, so no `blob:` URL (and no
/// CSP exception) is needed; `jsqr` loads on first use.
export async function readQr(file: Blob): Promise<string | null> {
	const bitmap = await createImageBitmap(file);
	try {
		const scale = Math.min(
			1,
			MAX_SIDE / Math.max(bitmap.width, bitmap.height)
		);
		const width = Math.max(1, Math.round(bitmap.width * scale));
		const height = Math.max(1, Math.round(bitmap.height * scale));
		const canvas =
			typeof OffscreenCanvas === 'undefined'
				? Object.assign(document.createElement('canvas'), {
						width,
						height,
					})
				: new OffscreenCanvas(width, height);
		const context = canvas.getContext('2d');
		if (!context) return null;
		context.drawImage(bitmap, 0, 0, width, height);
		const pixels = context.getImageData(0, 0, width, height);
		const { default: jsQR } = await import('jsqr');
		return jsQR(pixels.data, pixels.width, pixels.height)?.data ?? null;
	} finally {
		bitmap.close();
	}
}
