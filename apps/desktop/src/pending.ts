import { confirm } from '@wirecore/wirelayer-vue';
import { idbItem } from '@wirevault/client/lib/idb';
import type {
	PendingEntry,
	PendingStore,
} from '@wirevault/client/lib/pendingQueue';
import { i18n } from './i18n';
import {
	confirmDisconnect,
	onDisconnect,
	session,
	type Account,
} from './session';

/// The queue of offline edits (`createClient({ pendingStore })`) in the
/// WebView's IndexedDB, one per `{ server, userId }`, with the collisions of
/// its merges until the user dismisses them: another account never sees or
/// sends it.

const name = (account: Account) => `${account.server} ${account.userId}`;
const conflictsOf = (account: Account) =>
	idbItem<[string, string[]][]>(`conflicts ${name(account)}`);
const queueOf = (account: Account): PendingStore => ({
	...idbItem<PendingEntry[]>(`pending ${name(account)}`),
	conflicts: conflictsOf(account),
});

const waiting = async (account: Account) =>
	(await queueOf(account).getValue())?.length ?? 0;

// Not connected: nothing waits.
const NONE: PendingStore = {
	getValue: async () => null,
	setValue: async () => {},
	removeValue: async () => {},
};

const t = (key: string, count?: number) =>
	count === undefined
		? i18n.global.t(key)
		: i18n.global.t(key, { count }, count);

/// The connected account's queue, bound when the client asks for it.
export function pendingQueue(): () => PendingStore {
	// Disconnecting with edits waiting asks first; yes discards them.
	confirmDisconnect('Warteschlange', async (account) => {
		const count = await waiting(account);
		return (
			!count ||
			confirm({
				title: t('pending.disconnectTitle', count),
				description: t('pending.disconnectBody', count),
				confirmLabel: t('pending.disconnect'),
				cancelLabel: t('pending.cancel'),
				status: 'danger',
			})
		);
	});
	// Another account connects: the old one's edits stay only if wanted;
	// they wait for that account and are never sent with another.
	onDisconnect('Warteschlange', async (account, switching) => {
		if (
			switching &&
			(await waiting(account)) &&
			!(await confirm({
				title: t('pending.switchTitle'),
				description: t('pending.switchBody'),
				confirmLabel: t('pending.discard'),
				cancelLabel: t('pending.keep'),
				status: 'danger',
			}))
		)
			return;
		await queueOf(account).removeValue();
		await conflictsOf(account).removeValue();
	});
	return () =>
		session.server && session.userId
			? queueOf({ server: session.server, userId: session.userId })
			: NONE;
}
