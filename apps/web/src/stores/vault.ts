import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
import * as keysApi from '../lib/keysApi';
import { score } from '../lib/passwordStrength';
import { useSessionStore } from './session';

export type VaultStatus = 'no-keys' | 'locked' | 'unlocked';

const MIN_LENGTH = 12;
const MIN_SCORE = 3;
const KEY_ID = 1;
const STORAGE_KEY = 'wirevault.autoLockMinutes';

export function autoLockMinutes() {
	const stored = Number(localStorage.getItem(STORAGE_KEY));
	return Number.isFinite(stored) && stored >= 1 && stored <= 240
		? stored
		: 15;
}

export function setAutoLockMinutes(minutes: number) {
	localStorage.setItem(
		STORAGE_KEY,
		String(Math.min(240, Math.max(1, Math.round(minutes))))
	);
}

export const useVaultStore = defineStore('vault', () => {
	// A new page always starts locked: handles live only in the worker.
	const status = ref<VaultStatus>('locked');
	// Whether `status` was checked against the server for this session.
	const checked = ref(false);
	// Shown once after setup; cleared when the user confirms them.
	const recoveryCodes = ref<string[]>([]);
	// Internal: never exposed to components.
	let keyHandle: number | undefined;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	let hiddenAt: number | undefined;

	const user = () => useSessionStore().user!;

	async function init() {
		status.value = (await keysApi.getMyKeys()) ? 'locked' : 'no-keys';
		checked.value = true;
	}

	function reset() {
		checked.value = false;
		recoveryCodes.value = [];
	}

	function unlocked(handle: number) {
		// A second unlock must not leave the first handle behind.
		if (keyHandle !== undefined) void cryptoApi.releaseKey(keyHandle);
		keyHandle = handle;
		status.value = 'unlocked';
		startAutoLock();
	}

	// Email and name count as guessable input.
	async function assertStrong(password: string) {
		const { email, name } = user();
		const inputs = [email, ...(name ? [name] : [])];
		if (
			password.length < MIN_LENGTH ||
			(await score(password, inputs)) < MIN_SCORE
		)
			throw new Error('WEAK_PASSWORD');
	}

	async function setup(masterPassword: string) {
		await assertStrong(masterPassword);
		const account = await cryptoApi.setupAccount(
			user().id,
			KEY_ID,
			masterPassword
		);
		try {
			await keysApi.createMyKeys({
				publicKey: account.publicKey,
				password: account.password,
				recovery: account.recovery.map((r) => ({
					...r.wrap,
					label: r.label,
				})),
			});
		} catch (error) {
			await cryptoApi.releaseKey(account.keyHandle);
			// Another tab was first: its keys stand, show no second code set.
			if (errorCode(error) === 'K-EX') {
				status.value = 'locked';
				return;
			}
			throw error;
		}
		recoveryCodes.value = account.recovery.map((r) => r.code);
		unlocked(account.keyHandle);
	}

	async function unlock(masterPassword: string) {
		const keys = await keysApi.getMyKeys();
		const wrap = keys?.wraps.find((w) => w.type === 'password');
		if (!keys || !wrap) throw new Error('K-NF');
		// DECRYPT_FAILED, KEY_MISMATCH and KDF_PARAMS reach the caller as is.
		unlocked(
			await cryptoApi.unlockAccount(
				user().id,
				keys.keyId,
				'password',
				masterPassword,
				wrap,
				keys.publicKey
			)
		);
	}

	async function recover(code: string, newMasterPassword: string) {
		await assertStrong(newMasterPassword);
		const keys = await keysApi.getMyKeys();
		if (!keys) throw new Error('K-NF');
		const label = code.trim().slice(0, 4).toUpperCase();
		const wraps = keys.wraps
			.filter((w) => w.type === 'recovery_code' && !w.usedAt)
			.sort(
				(a, b) => Number(b.label === label) - Number(a.label === label)
			);
		for (const wrap of wraps) {
			let handle: number;
			try {
				handle = await cryptoApi.unlockAccount(
					user().id,
					keys.keyId,
					'recovery_code',
					code.trim(),
					wrap,
					keys.publicKey
				);
			} catch (error) {
				if ((error as Error).message === 'DECRYPT_FAILED') continue;
				throw error;
			}
			try {
				await keysApi.replacePasswordWrap(
					await cryptoApi.rewrapPassword(
						handle,
						user().id,
						keys.keyId,
						newMasterPassword
					)
				);
				await keysApi.markRecoveryUsed(wrap.id);
			} catch (error) {
				// e.g. A-RA: the caller asks for the login password and retries.
				await cryptoApi.releaseKey(handle);
				throw error;
			}
			unlocked(handle);
			return;
		}
		throw new Error('DECRYPT_FAILED');
	}

	function acknowledgeCodes() {
		recoveryCodes.value = [];
	}

	async function lock() {
		stopAutoLock();
		keyHandle = undefined;
		status.value = 'locked';
		await cryptoApi.lockAll();
	}

	function onActivity() {
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => void lock(), autoLockMinutes() * 60_000);
	}

	function onVisibility() {
		if (document.visibilityState === 'hidden') hiddenAt = Date.now();
		else if (
			hiddenAt !== undefined &&
			Date.now() - hiddenAt > autoLockMinutes() * 60_000
		)
			void lock();
	}

	function startAutoLock() {
		stopAutoLock();
		onActivity();
		document.addEventListener('pointerdown', onActivity);
		document.addEventListener('keydown', onActivity);
		document.addEventListener('visibilitychange', onVisibility);
	}

	function stopAutoLock() {
		clearTimeout(idleTimer);
		document.removeEventListener('pointerdown', onActivity);
		document.removeEventListener('keydown', onActivity);
		document.removeEventListener('visibilitychange', onVisibility);
		hiddenAt = undefined;
	}

	return {
		status,
		checked,
		recoveryCodes,
		init,
		reset,
		setup,
		unlock,
		recover,
		acknowledgeCodes,
		lock,
	};
});
