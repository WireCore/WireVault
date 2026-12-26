import { ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { useVaultStore } from '@wirevault/client/stores/vault';
import { lockFromRust } from './host';
import { session, type Account } from './session';

/// The auto-lock setting, per account: minutes without use (1 to 240), or 0
/// for "only when the app quits". Not a secret, so it stays after
/// disconnecting; another account never reads it.

const DEFAULT = 15;
const key = (account: Account) =>
	`wirevault:autoLock:${account.server}|${account.userId}`;

// Bumped on every change: localStorage is not reactive.
const changed = ref(0);

const valid = (minutes: number) =>
	minutes === 0 ||
	(Number.isInteger(minutes) && minutes >= 1 && minutes <= 240);

export function autoLockMinutes(account: Account) {
	const stored = localStorage.getItem(key(account));
	const minutes = stored === null ? NaN : Number(stored);
	return valid(minutes) ? minutes : DEFAULT;
}

/// `false` if `minutes` is out of range (nothing stored).
export function setAutoLockMinutes(account: Account, minutes: number) {
	if (!valid(minutes)) return false;
	localStorage.setItem(key(account), String(minutes));
	changed.value++;
	return true;
}

/// Rust decides when to lock (`idle.rs`) and sends `vault://lock`. It gets the
/// connected account's minutes while the vault is unlocked and 0 (never)
/// otherwise, at once on unlock, on a change and on an account switch, and
/// every use of the app, which counts where the system tells no idle time.
/// A lock Rust still holds is taken at start and when the window shows.
export function startAutoLock() {
	const vault = useVaultStore();
	// `unlock`: the vault just opened, so Rust starts its idle clock anew
	// and drops a lock still pending from before.
	let open = false;
	watch(
		() => {
			void changed.value;
			const { server, userId } = session;
			const unlocked =
				vault.status === 'unlocked' && !!server && !!userId;
			const minutes = unlocked
				? autoLockMinutes({ server: server!, userId: userId! })
				: 0;
			return `${unlocked}:${minutes}`;
		},
		(state) => {
			const [unlocked, minutes] = state.split(':');
			const unlock = unlocked === 'true' && !open;
			open = unlocked === 'true';
			void invoke('auto_lock', {
				minutes: Number(minutes),
				...(unlock && { unlock }),
			}).catch(() => {});
		},
		{ immediate: true }
	);
	const used = () => void invoke('auto_lock_activity').catch(() => {});
	document.addEventListener('pointerdown', used, true);
	document.addEventListener('keydown', used, true);
	// A lock sent while the page was gone (a reload) or hidden.
	const pending = () =>
		void invoke<boolean>('auto_lock_pending')
			.then((lock) => (lock ? lockFromRust() : undefined))
			.catch(() => {});
	pending();
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') pending();
	});
}
