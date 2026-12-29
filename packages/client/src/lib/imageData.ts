/// The longest picture of a vault or an entry, as a data URL (the server's limit of the
/// sealed one follows from it).
export const MAX_IMAGE = 16_000;

/// A picture another member sealed may be any text: only a small raster image
/// inside a data URL is shown, nothing that loads from elsewhere.
export const isImageData = (value: string) =>
	value.length <= MAX_IMAGE &&
	/^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);

/// A picture or a chosen icon. An icon of a later client passes too: it is
/// kept, and drawn as if there were none.
export const isIcon = (value: string) =>
	isImageData(value) || /^lucide:[a-z0-9-]{1,32}$/.test(value);

/// The own picture or icon of an entry, folder or collection: its key `icon`,
/// kept inside the encrypted record. Whoever may write it sets it, so it is
/// checked.
export const itemIcon = (item: { [key: string]: unknown }) =>
	typeof item.icon === 'string' && isIcon(item.icon) ? item.icon : undefined;

/// The icons to choose from instead of a picture. Each app draws them with
/// Lucide; a name is stored for good, so none is ever renamed.
export const ICON_NAMES = [
	'key',
	'lock',
	'shield',
	'fingerprint',
	'user',
	'users',
	'building',
	'briefcase',
	'house',
	'heart',
	'star',
	'folder',
	'archive',
	'book',
	'file-text',
	'clipboard',
	'mail',
	'phone',
	'message',
	'calendar',
	'globe',
	'cloud',
	'server',
	'database',
	'hard-drive',
	'network',
	'router',
	'wifi',
	'monitor',
	'laptop',
	'smartphone',
	'printer',
	'terminal',
	'code',
	'bug',
	'git-branch',
	'cpu',
	'plug',
	'credit-card',
	'wallet',
	'bank',
	'receipt',
	'shopping-cart',
	'package',
	'car',
	'plane',
	'map-pin',
	'camera',
	'music',
	'gamepad',
	'graduation-cap',
	'wrench',
	'flask',
	'coffee',
	'gift',
	'leaf',
] as const;
export type IconName = (typeof ICON_NAMES)[number];

/// How a chosen icon is stored, in the place of a picture's data URL.
export const ICON_PREFIX = 'lucide:';
