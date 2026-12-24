import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { device } from '../../modules/device';
import { t } from '../i18n';
import { compat } from './compat';
import { canChangeMeta } from './itemView';

export const CLEAR_AFTER_SECONDS = 30;

/// Copies `value` marked as sensitive (Android 13+ shows no preview and
/// keeps it out of the keyboard's clipboard history; iOS keeps it on this
/// device) and clears it after 30 seconds, also when the app is in the
/// background (Android: a short foreground service with a notification that
/// names the clear, never the value). Never logged. Copying from an item
/// counts as its use.
export function copySecret(value: string, entry?: DecryptedItem) {
	device.copySensitive(
		value,
		CLEAR_AFTER_SECONDS,
		t('copy.clearing', { seconds: String(CLEAR_AFTER_SECONDS) }),
		t('copy.channel')
	);
	if (entry) markUsed(entry);
}

/// "Zuletzt genutzt": the last use goes into the own meta, where that may
/// change (`canChangeMeta`).
export function markUsed(entry: DecryptedItem) {
	const items = useItemsStore();
	if (!canChangeMeta(items, entry, compat.readOnly)) return;
	void items
		.setMeta(entry.id, { lastUsedAt: new Date().toISOString() })
		.catch(() => {});
}

/// Favorite on or off (only where `canChangeMeta`; the caller hides it
/// elsewhere).
export function setFavorite(entry: DecryptedItem, favorite: boolean) {
	const items = useItemsStore();
	if (!canChangeMeta(items, entry, compat.readOnly)) return Promise.resolve();
	return items.setMeta(entry.id, { favorite });
}
