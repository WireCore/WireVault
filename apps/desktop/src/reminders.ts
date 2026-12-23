import { watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { findExpiring } from '@wirevault/client/lib/health';
import { useHealthStore } from '@wirevault/client/stores/health';
import { useItemsStore } from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { i18n } from './i18n';
import { session, type Account } from './session';

/// One system notification per day for expiring and old passwords. It says
/// how many, never which: a notification can show on a locked screen, so
/// titles and values stay out. Not a secret, so the day stays after
/// disconnecting; another account never reads it.

const key = (account: Account) =>
	`wirevault:reminder:${account.server}|${account.userId}`;
const day = (now: Date) =>
	`${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

/// The notification's text for the counts, or null when there is nothing to
/// say.
export function reminderBody(
	expiring: number,
	stale: number,
	t: (key: string, count: number) => string
) {
	const lines = [
		expiring ? t('desktop.reminder.expiring', expiring) : '',
		stale ? t('desktop.reminder.stale', stale) : '',
	].filter(Boolean);
	return lines.length ? lines.join('\n') : null;
}

/// Shows the notification unless it was shown today (local date) or there is
/// nothing to say; returns whether it was shown. Never throws.
export function remindOnce(account: Account, now = new Date()) {
	// One run at a time: a second trigger joins the first instead of showing
	// a second notification.
	running ??= send(account, now).finally(() => (running = null));
	return running;
}
let running: Promise<boolean> | null = null;

async function send(account: Account, now: Date) {
	if (localStorage.getItem(key(account)) === day(now)) return false;
	try {
		const { items } = useItemsStore();
		const live = [...items.values()].filter((e) => !e.deletedAt);
		const body = reminderBody(
			(await findExpiring(live, now.getTime())).length,
			useHealthStore().stale().length,
			(k, count) => i18n.global.t(k, { count }, count)
		);
		if (!body) return false;
		// Marked before sending: nothing can slip in between. A failed send
		// gives the day back.
		localStorage.setItem(key(account), day(now));
		try {
			await invoke('notify', {
				title: i18n.global.t('desktop.reminder.title'),
				body,
			});
		} catch (error) {
			localStorage.removeItem(key(account));
			throw error;
		}
		return true;
	} catch {
		return false;
	}
}

/// Checks when the vault is open and its items were (re)loaded (`load`
/// replaces the map, an edit does not), and every hour after, so a day that
/// turns while the app runs is caught.
export function startReminders() {
	const vault = useVaultStore();
	const items = useItemsStore();
	const check = () => {
		const { server, userId } = session;
		if (vault.status === 'unlocked' && server && userId && items.items.size)
			void remindOnce({ server, userId });
	};
	watch(() => [vault.status, items.items], check, { immediate: true });
	setInterval(check, 3_600_000);
}
