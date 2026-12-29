import { MAX_IMAGE } from '@wirevault/client/lib/imageData';

/// The middle square of an image file as a small data URL: the picture
/// of a vault, collection or entry, or a smaller one of a folder. Rejects for a
/// file the browser cannot read as an image.
export async function vaultIcon(file: Blob, small = false): Promise<string> {
	const size = small ? 64 : 96;
	const bitmap = await createImageBitmap(file);
	try {
		const side = Math.min(bitmap.width, bitmap.height);
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = size;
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
			size,
			size
		);
		// A browser that cannot write WebP answers with a PNG, which a photo
		// makes too large: JPEG always fits.
		const url = canvas.toDataURL('image/webp', 0.85);
		return url.length <= (small ? MAX_IMAGE / 4 : MAX_IMAGE)
			? url
			: canvas.toDataURL('image/jpeg', 0.8);
	} finally {
		bitmap.close();
	}
}
