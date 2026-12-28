/// The longest picture of a vault, as a data URL (the server's limit of the
/// sealed one follows from it).
export const MAX_IMAGE = 16_000;

/// A picture another member sealed may be any text: only a small raster image
/// inside a data URL is shown, nothing that loads from elsewhere.
export const isImageData = (value: string) =>
	value.length <= MAX_IMAGE &&
	/^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
