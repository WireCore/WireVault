import type { Account } from './session';

/// The auto-lock setting, per account: minutes without use (1 to 240), or 0
/// for "only when the app quits". T9 applies it. Not a secret, so it stays
/// after disconnecting; another account never reads it.

const DEFAULT = 15;
const key = (account: Account) =>
	`wirevault:autoLock:${account.server}|${account.userId}`;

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
	return true;
}
