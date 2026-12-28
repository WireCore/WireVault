import { MAX_IMAGE } from '@wirevault/client/lib/imageData';

const SIZE = 96;

/// The middle square of an image file as a small data URL: the picture
/// of a vault or an entry. Rejects for a file the browser cannot read as an image.
export async function vaultIcon(file: Blob): Promise<string> {
	const bitmap = await createImageBitmap(file);
	try {
		const side = Math.min(bitmap.width, bitmap.height);
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = SIZE;
		const context = canvas.getContext('2d')!;
		context.imageSmoothingQuality = 'high';
		context.drawImage(
			bitmap,
			(bitmap.width - side) / 2,
			(bitmap.height - side) / 2,
			side,
			side,
			0,
			0,
			SIZE,
			SIZE
		);
		// A browser that cannot write WebP answers with a PNG, which a photo
		// makes too large: JPEG always fits.
		const url = canvas.toDataURL('image/webp', 0.85);
		return url.length <= MAX_IMAGE
			? url
			: canvas.toDataURL('image/jpeg', 0.8);
	} finally {
		bitmap.close();
	}
}
