import {
	createOfflineCache,
	type Kept,
} from '@wirevault/client/lib/offlineCache';
import { idbItem } from './idb';

/// The extension's offline copy (`createOfflineCache`), in its IndexedDB:
/// out of the content scripts' reach.
export const cache = idbItem<Kept>('cache');

export const { cachedFetch, isOffline, drop, settled } =
	createOfflineCache(cache);
