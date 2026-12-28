import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi, type UserDataKind } from '../crypto/cryptoApi';
import { authClient } from '../lib/authClient';
import { appStateSource, pageAutoLock } from '../lib/autoLock';
import * as emergencyApi from '../lib/emergencyApi';
import { ApiError, errorCode } from '../lib/errors';
import * as keysApi from '../lib/keysApi';
import * as sendApi from '../lib/sendApi';
import type { SealedKey, StoredKeys, StoredWrap } from '../lib/keysApi';
import { offlineUnlock, unreachable } from '../lib/offlineCache';
import { score } from '../lib/passwordStrength';
import * as vaultApi from '../lib/vaultApi';
import { useEmergencyStore } from './emergency';
import { useGeneratorStore } from './generator';
import { useHealthStore } from './health';
import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';
import { useRecoveryStore } from './recovery';
import { useRotationStore } from './rotation';
import { useSendsStore } from './sends';
import { useSessionStore } from './session';

export type VaultStatus = 'no-keys' | 'locked' | 'unlocked';

const MIN_LENGTH = 12;
const MIN_SCORE = 3;
const KEY_ID = 1;
// The server's limit of entries per merge batch.
const MERGE_BATCH = 500;
const STORAGE_KEY = 'wirevault.autoLockMinutes';
// Before each look at the server's key after a rotate with an unknown outcome.
const CHECK_WAITS = [0, 1000, 3000];

// Errors of a key that does not open the given envelope (wrong key or bad
// data); anything else (a freed handle after a lock, the worker) is not one.
const NOT_OPENING = new Set([
	'DECRYPT_FAILED',
	'INVALID_ENVELOPE',
	'KEY_LENGTH',
	'ITEM_INVALID',
]);
const notOpening = (error: unknown) =>
	NOT_OPENING.has((error as Error | undefined)?.message ?? '');

// Same normalization as `recovery::normalize` in the core, without hyphens.
const normalizeCode = (code: string) =>
	code
		.toUpperCase()
		.replace(/[^0-9A-Z]/g, '')
		.replace(/[IL]/g, '1')
		.replace(/O/g, '0');
// 6 groups of 4 in the code alphabet (Crockford Base32 without I, L, O, U).
const CODE_SHAPE = /^[0-9A-HJKMNP-TV-Z]{24}$/;

// The recovery code wraps to try for `code`: unused ones, the one whose label
// matches first.
function codeWraps(wraps: StoredWrap[], code: string) {
	const label = normalizeCode(code).slice(0, 4);
	return wraps
		.filter((w) => w.type === 'recovery_code' && !w.usedAt)
		.sort((a, b) => Number(b.label === label) - Number(a.label === label));
}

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
	// Setup got 409 K-EX: the keys exist, but this client never saw the codes.
	const keysExisted = ref(false);
	// Locked because the proof failed with K-PF: the account key was switched
	// (a recovery approved elsewhere); cleared by the next unlock.
	const keyChanged = ref(false);
	// Locked because a key rotation's outcome stayed unknown; cleared by the
	// next unlock.
	const rotateUnknown = ref(false);
	// A key rotation runs in this tab: the rotation engine starts no step.
	const accountRotating = ref(false);
	// Older account keys sealed by an approved recovery, as seen at unlock.
	const sealed = ref<SealedKey[]>([]);
	// Internal: never exposed to components.
	let keyHandle: number | undefined;
	// Result of `publicKeyOf(keyHandle)`: the only key vault keys are wrapped to.
	let publicKey: Uint8Array | undefined;
	// The open key's id and data key wrap (null: derived).
	let keyId = KEY_ID;
	let dataKeyWrap: string | null = null;
	let idleTimer: ReturnType<typeof setTimeout> | undefined;
	let hiddenAt: number | undefined;
	let unsubscribeAppState: (() => void) | undefined;

	const user = () => useSessionStore().user!;

	async function init() {
		status.value = (await keysApi.getMyKeys()) ? 'locked' : 'no-keys';
		checked.value = true;
	}

	function reset() {
		checked.value = false;
		recoveryCodes.value = [];
		keysExisted.value = false;
	}

	// Shows the server that this session can open the private key.
	async function prove(handle: number) {
		const challenge = await vaultApi.proofChallenge();
		const tag = await cryptoApi.proveKeyPossession(
			handle,
			challenge.serverPublicKey,
			challenge.nonce
		);
		await vaultApi.sendProof(challenge.id, tag);
	}

	// The proof belongs to the session: after a new login the server asks for
	// it again (403 K-PR), so repeat it once and retry. K-PF: the open key is
	// no longer the account's key, so nothing may be written with it.
	async function withProof<T>(action: () => Promise<T>): Promise<T> {
		try {
			return await action();
		} catch (error) {
			if (errorCode(error) !== 'K-PR' || keyHandle === undefined)
				throw error;
			try {
				await prove(keyHandle);
			} catch (failure) {
				if (errorCode(failure) === 'K-PF') {
					keyChanged.value = true;
					// The caller must see K-PF, even if locking failed.
					await lock().catch(() => {});
				}
				throw failure;
			}
			return action();
		}
	}

	// For the items store only: the open account key, its verified public key,
	// its id and its data key wrap.
	function unlockedKeys() {
		if (keyHandle === undefined || !publicKey) throw new Error('LOCKED');
		return { handle: keyHandle, publicKey, keyId, dataKeyWrap };
	}

	// `keys`: what the server said about the opened key (none after setup).
	// `autoLock`: the page's idle timer; the extension locks by itself.
	async function unlocked(
		handle: number,
		keys?: StoredKeys,
		autoLock = true
	) {
		let key: Uint8Array;
		try {
			key = await cryptoApi.publicKeyOf(handle);
		} catch (error) {
			// The caller has handed the handle over: no one else frees it.
			await Promise.resolve(cryptoApi.releaseKey(handle)).catch(() => {});
			throw error;
		}
		// A second unlock must not leave the first handle behind.
		if (keyHandle !== undefined) void cryptoApi.releaseKey(keyHandle);
		keyHandle = handle;
		publicKey = key;
		keyId = keys?.keyId ?? KEY_ID;
		dataKeyWrap = keys?.dataKeyWrap ?? null;
		sealed.value = validSealed(keys?.sealed ?? []);
		keysExisted.value = false;
		keyChanged.value = false;
		rotateUnknown.value = false;
		status.value = 'unlocked';
		if (autoLock && pageAutoLock()) startAutoLock();
		useOrgsStore().start();
	}

	/// For the browser extension: opens the vault with the account key its
	/// popup unlocked and handed over (`handle`, imported into this backend).
	/// The session's proof comes with the first call that needs it
	/// (`withProof`); the extension locks by itself (alarms, idle).
	async function adopt(handle: number, keys: StoredKeys) {
		const key = await cryptoApi.publicKeyOf(handle).catch(() => undefined);
		if (!key || vaultApi.toB64(key) !== vaultApi.toB64(keys.publicKey)) {
			await Promise.resolve(cryptoApi.releaseKey(handle)).catch(() => {});
			throw new Error('KEY_MISMATCH');
		}
		await unlocked(handle, keys, false);
		useRecoveryStore().pending = keys.pending;
	}

	// Email and name count as guessable input: the own, or those of the
	// account the password is for (`account`, an emergency takeover).
	async function assertStrong(
		password: string,
		account: { email: string; name?: string | null } = user()
	) {
		const { email, name } = account;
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
				keysExisted.value = true;
				return;
			}
			throw error;
		}
		recoveryCodes.value = account.recovery.map((r) => r.code);
		// The keys exist now and the codes must be shown: a failed proof is
		// repeated by `withProof` on the first call that needs it.
		await prove(account.keyHandle).catch(() => {});
		await unlocked(account.keyHandle);
	}

	async function unlock(masterPassword: string) {
		const keys = await keysApi.getMyKeys();
		const wrap = keys?.wraps.find((w) => w.type === 'password');
		if (!keys || !wrap) throw new Error('K-NF');
		// DECRYPT_FAILED, KEY_MISMATCH and KDF_PARAMS reach the caller as is.
		const handle = await cryptoApi.unlockAccount(
			user().id,
			keys.keyId,
			'password',
			masterPassword,
			wrap,
			keys.publicKey
		);
		await finishUnlock(handle, keys);
	}

	/// Unlocks with the account key itself, handed over by another app (the
	/// desktop app to the extension, Windows Hello): no Argon2id, but the
	/// same check of the public key and the proof as `unlock`.
	async function unlockWithKey(accountKey: Uint8Array) {
		const keys = await keysApi.getMyKeys();
		if (!keys) throw new Error('K-NF');
		await unlockWithHandle(await cryptoApi.importKey(accountKey), keys);
	}

	/// Unlocks with an account key handle the backend opened itself (the
	/// mobile app's biometric unlock, `openBiometric`), for the account's
	/// `keys`: the same check of the public key and the proof as
	/// `unlockWithKey`. The handle is handed over: freed if this fails.
	async function unlockWithHandle(handle: number, keys: StoredKeys) {
		const key = await cryptoApi.publicKeyOf(handle).catch(() => undefined);
		if (!key || vaultApi.toB64(key) !== vaultApi.toB64(keys.publicKey)) {
			await Promise.resolve(cryptoApi.releaseKey(handle)).catch(() => {});
			throw new Error('KEY_MISMATCH');
		}
		await finishUnlock(handle, keys);
	}

	// The end of an unlock: the session's proof, then the vault opens.
	async function finishUnlock(handle: number, keys: StoredKeys) {
		try {
			await prove(handle);
		} catch (error) {
			// Offline: the proof comes with the first call that needs it
			// (`withProof`), as after `adopt`.
			if (!(offlineUnlock() && unreachable(error))) {
				await cryptoApi.releaseKey(handle);
				throw error;
			}
		}
		await unlocked(handle, keys);
		useRecoveryStore().pending = keys.pending;
	}

	async function recover(code: string, newMasterPassword: string) {
		await assertStrong(newMasterPassword);
		const keys = await keysApi.getMyKeys();
		if (!keys) throw new Error('K-NF');
		for (const wrap of codeWraps(keys.wraps, code)) {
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
				// The server wants the proof before it changes any wrap.
				await prove(handle);
				await keysApi.replacePasswordWrap(
					await cryptoApi.rewrapPassword(
						handle,
						user().id,
						keys.keyId,
						newMasterPassword
					)
				);
			} catch (error) {
				// e.g. A-RA: the caller asks for the login password and retries.
				await cryptoApi.releaseKey(handle);
				throw error;
			}
			// The new password wrap is stored: the vault is open even if the
			// code could not be marked as used.
			await unlocked(handle, keys);
			useRecoveryStore().pending = keys.pending;
			try {
				await keysApi.markRecoveryUsed(wrap.id);
				return { marked: true };
			} catch {
				return { marked: false };
			}
		}
		throw new Error('DECRYPT_FAILED');
	}

	// Both need an unlocked vault and a fresh session (A-RA is the caller's).
	async function changeMasterPassword(newPassword: string) {
		await assertStrong(newPassword);
		const keys = await keysApi.getMyKeys();
		if (!keys || keyHandle === undefined) throw new Error('K-NF');
		const wrap = await cryptoApi.rewrapPassword(
			keyHandle,
			user().id,
			keys.keyId,
			newPassword
		);
		await withProof(() => keysApi.replacePasswordWrap(wrap));
	}

	async function regenerateRecoveryCodes() {
		const keys = await keysApi.getMyKeys();
		if (!keys || keyHandle === undefined) throw new Error('K-NF');
		const fresh = await cryptoApi.newRecoveryCodes(
			keyHandle,
			user().id,
			keys.keyId
		);
		const list = fresh.map((r) => ({ ...r.wrap, label: r.label }));
		try {
			await withProof(() => keysApi.replaceRecoveryWraps(list));
		} catch (error) {
			// The answer got lost on the way (network error): the server may
			// have stored the new set. Only if it did, the new codes are valid.
			if (!(error instanceof TypeError) || !(await stored(fresh)))
				throw error;
		}
		recoveryCodes.value = fresh.map((r) => r.code);
	}

	// Whether the server holds exactly this set of recovery codes (by label).
	async function stored(fresh: { label: string }[]) {
		const keys = await keysApi.getMyKeys().catch(() => null);
		const labels = (list: (string | null)[]) => list.sort().join();
		return (
			!!keys &&
			labels(
				keys.wraps
					.filter((w) => w.type === 'recovery_code' && !w.usedAt)
					.map((w) => w.label)
			) === labels(fresh.map((r) => r.label))
		);
	}

	// Opens sealed key `old` with its old master password or one of its codes
	// (WRONG_SECRET if none fits). A code-shaped secret tries the unused code
	// whose label matches first, then the password; anything else only the
	// password: a code wrap with another label cannot open.
	async function openSealed(old: SealedKey, secret: string) {
		const normalized = normalizeCode(secret);
		const tries: [string, StoredWrap][] = old.wraps
			.filter((w) => w.type === 'password')
			.map((w) => ['password', w]);
		if (CODE_SHAPE.test(normalized))
			tries.unshift(
				...old.wraps
					.filter(
						(w) =>
							w.type === 'recovery_code' &&
							!w.usedAt &&
							w.label === normalized.slice(0, 4)
					)
					.map((w): [string, StoredWrap] => ['recovery_code', w])
			);
		for (const [kind, wrap] of tries) {
			try {
				return await cryptoApi.openSealedAccount(
					user().id,
					old.keyId,
					kind,
					kind === 'password' ? secret : secret.trim(),
					wrap,
					old.publicKey
				);
			} catch (error) {
				// KEY_MISMATCH and KDF_PARAMS stop: the server's data is wrong.
				if ((error as Error).message !== 'DECRYPT_FAILED') throw error;
			}
		}
		throw new Error('WRONG_SECRET');
	}

	// Only an older key that is not the active one can be sealed.
	const validSealed = (list: SealedKey[]) =>
		list.filter(
			(k) =>
				k.keyId < keyId &&
				(!publicKey ||
					vaultApi.toB64(k.publicKey) !== vaultApi.toB64(publicKey))
		);

	/// Brings back what only sealed key `sealedKeyId` opens: own user grants
	/// and membership keys re-wrapped to the active key, folders and metas
	/// sealed with the active data key, in batches; then the sealed key is
	/// deleted. Only what the active key does not open yet is collected, so a
	/// failed run is simply started again; after a folder or meta changed on
	/// another device (409 S-CF) once right away. Used codes of the sealed key are
	/// not marked: the server marks only the active key's, and the sealed key
	/// goes with its wraps at the end.
	async function restoreSealed(sealedKeyId: number, secret: string) {
		if (keyHandle === undefined || !publicKey) throw new Error('LOCKED');
		const active = keyHandle;
		const to = publicKey;
		const activeKeyId = keyId;
		const activeWrap = dataKeyWrap;
		const uid = user().id;
		const old = (await keysApi.getMyKeys())?.sealed.find(
			(k) => k.keyId === sealedKeyId
		);
		if (!old) throw new Error('K-NF');
		if (!validSealed([old]).length) throw new Error('SEALED_KEY_INVALID');
		const oldKey = await openSealed(old, secret);
		// Locked meanwhile (idle, hidden tab, K-PF): every handle is gone, so
		// nothing collected after it would be complete.
		const alive = () => {
			if (keyHandle !== active) throw new Error('LOCKED');
		};
		const handles = [oldKey];
		const release = (handle: number) =>
			void cryptoApi.releaseKey(handle).catch(() => {});
		const keep = async (opening: Promise<number>) => {
			const handle = await opening;
			handles.push(handle);
			return handle;
		};
		// The opened value, or undefined if the envelope does not open with
		// that key; any other failure is thrown.
		const tryOpen = <T>(opening: Promise<T>) =>
			opening.catch((error: unknown) => {
				if (notOpening(error)) return undefined;
				throw error;
			});
		// Wraps what `open(oldKey)` opens and `open(active)` does not.
		const rewrap = async (
			open: (account: number) => Promise<number>,
			wrap: (key: number) => Promise<string>
		) => {
			const probe = await tryOpen(open(active));
			if (probe !== undefined) {
				release(probe);
				return;
			}
			const key = await tryOpen(open(oldKey));
			if (key === undefined) return;
			try {
				return await wrap(key);
			} finally {
				release(key);
			}
		};
		try {
			// As at unlock: unwrapped if the key has a wrap, else derived.
			const dataKeyOf = (
				account: number,
				wrap: string | null,
				id: number
			) =>
				keep(
					wrap
						? cryptoApi.unwrapUserDataKey(account, wrap, uid, id)
						: cryptoApi.deriveUserDataKey(account)
				);
			const oldData = await dataKeyOf(oldKey, old.dataKeyWrap, old.keyId);
			const newData = await dataKeyOf(active, activeWrap, activeKeyId);
			// Collects what only the old key opens and merges it in batches.
			const mergeAll = async () => {
				const envelopes = await withProof(() => keysApi.getEnvelopes());
				const found: Parameters<typeof keysApi.mergeSealed>[1] = {
					grants: [],
					membershipKeys: [],
					folders: [],
					metas: [],
					sends: [],
					requests: [],
				};
				for (const g of envelopes.grants) {
					const envelope = await rewrap(
						(account) =>
							cryptoApi.unwrapVaultKey(
								account,
								g.envelope,
								g.vaultId,
								g.keyVersion
							),
						// Only to the verified public key of the open account key.
						(key) =>
							cryptoApi.wrapVaultKey(
								key,
								to,
								g.vaultId,
								g.keyVersion
							)
					);
					if (envelope)
						found.grants.push({
							vaultId: g.vaultId,
							keyVersion: g.keyVersion,
							envelope,
						});
				}
				for (const m of envelopes.membershipKeys) {
					const privateWrap = await rewrap(
						(account) =>
							cryptoApi.unwrapMembershipKey(
								account,
								m.privateWrap,
								uid,
								m.orgId,
								m.keyId
							),
						(key) =>
							cryptoApi.wrapMembershipKey(
								key,
								to,
								uid,
								m.orgId,
								m.keyId
							)
					);
					if (privateWrap)
						found.membershipKeys.push({
							memberId: m.memberId,
							keyId: m.keyId,
							privateWrap,
						});
				}
				const data = await withProof(() => vaultApi.sync());
				// Sealed again with the active data key if only the old one opens it.
				const reseal = async (
					kind: UserDataKind,
					id: string,
					envelope: string
				) => {
					const open = (key: number) =>
						tryOpen(
							cryptoApi
								.openUserData(key, kind, uid, id, envelope)
								// Opened, whatever the value (JSON null included).
								.then((value) => ({ value }))
						);
					if (await open(newData)) return;
					const opened = await open(oldData);
					return opened
						? cryptoApi.sealUserData(
								newData,
								kind,
								uid,
								id,
								opened.value
							)
						: undefined;
				};
				for (const f of data.folders.filter((f) => !f.deletedAt)) {
					const name = await reseal('folder', f.id, f.name);
					if (name)
						found.folders.push({
							id: f.id,
							name,
							revision: f.revision,
						});
				}
				for (const m of data.metas) {
					const sealedMeta = await reseal(
						'item-meta',
						m.itemId,
						m.data
					);
					if (sealedMeta)
						found.metas.push({
							itemId: m.itemId,
							data: sealedMeta,
							revision: m.revision,
						});
				}
				// Sends and Reverse Send requests: titles, labels and request
				// keys under the data key (a request only the old key opens
				// takes no submission in).
				const ownerMeta = async (
					id: string,
					envelope: string | null
				) => {
					if (!envelope) return;
					const open = (key: number) =>
						tryOpen(cryptoApi.openSendOwnerMeta(key, envelope, id));
					if (await open(newData)) return;
					const plain = await open(oldData);
					return (
						plain && cryptoApi.sealSendOwnerMeta(newData, id, plain)
					);
				};
				const [sends, requests] = await Promise.all([
					withProof(sendApi.listSends),
					withProof(sendApi.listRequests),
				]);
				for (const s of sends) {
					const sealedMeta = await ownerMeta(s.id, s.ownerMeta);
					if (sealedMeta)
						found.sends.push({ id: s.id, ownerMeta: sealedMeta });
				}
				for (const r of requests) {
					const open = (key: number) =>
						tryOpen(
							cryptoApi.openSendRequestKey(
								key,
								r.privateKey,
								r.id
							)
						);
					let privateKey: string | undefined;
					const probe = await open(newData);
					if (probe !== undefined) release(probe);
					else {
						const key = await open(oldData);
						if (key !== undefined)
							try {
								privateKey = await cryptoApi.sealSendRequestKey(
									newData,
									key,
									r.id
								);
							} finally {
								release(key);
							}
					}
					const label = await ownerMeta(r.id, r.ownerMeta);
					if (privateKey || label)
						found.requests.push({
							id: r.id,
							privateKey: privateKey ?? r.privateKey,
							ownerMeta: label ?? r.ownerMeta,
						});
				}
				// Batches of at most MERGE_BATCH entries in all.
				const lists = Object.values(found) as unknown[][];
				while (lists.some((list) => list.length)) {
					let room = MERGE_BATCH;
					const take = <T>(list: T[]) => {
						const part = list.splice(0, room);
						room -= part.length;
						return part;
					};
					const batch = {
						grants: take(found.grants),
						membershipKeys: take(found.membershipKeys),
						folders: take(found.folders),
						metas: take(found.metas),
						sends: take(found.sends),
						requests: take(found.requests),
					};
					alive();
					await withProof(() =>
						keysApi.mergeSealed(old.keyId, batch)
					);
				}
				// The pins of the own emergency contacts, sealed again like
				// folders and metas (else they count as changed keys).
				const { contacts } = await withProof(() =>
					emergencyApi.getEmergency()
				);
				for (const c of contacts) {
					if (!c.ownerPin || c.state === 'revoked') continue;
					const pin = await reseal('emergency-pin', c.id, c.ownerPin);
					if (!pin) continue;
					alive();
					await withProof(() => emergencyApi.putPin(c.id, pin)).catch(
						(error: unknown) => {
							// Ended meanwhile: nothing to keep.
							if (
								!['EM-NF', 'EM-STATE'].includes(
									errorCode(error) ?? ''
								)
							)
								throw error;
						}
					);
				}
			};
			try {
				await mergeAll();
			} catch (error) {
				// A folder or meta changed on another device after it was read:
				// collect once more; a second conflict is reported.
				if (errorCode(error) !== 'S-CF') throw error;
				await mergeAll();
			}
			alive();
			await withProof(() => keysApi.deleteSealed(old.keyId));
		} finally {
			handles.forEach(release);
		}
		await reloadSealed();
	}

	/// Replaces the account key by a new one (key id + 1) for the same master
	/// password, checked first against the active wrap. Every own grant and
	/// membership key is opened with the open key and wrapped to the new one,
	/// the current data key is sealed under it, all in one `rotate` (proof,
	/// fresh session: A-RA is the caller's). Then the new key is the open one
	/// and its eight codes are shown once; after a clear refusal the open key
	/// stays and the new one is freed; an unknown outcome the server's key
	/// does not settle locks (ROTATE_UNKNOWN). Not while a pending or sealed
	/// key exists, nor while the rotation engine runs (ROTATION_BUSY): a step
	/// could wrap a membership key to the open key meanwhile.
	async function rotateAccountKey(masterPassword: string) {
		if (keyHandle === undefined || !publicKey) throw new Error('LOCKED');
		const rotation = useRotationStore();
		if (rotation.running) throw new Error('ROTATION_BUSY');
		accountRotating.value = true;
		let rotated = false;
		try {
			rotated = await rotateAccount(keyHandle, publicKey, masterPassword);
		} finally {
			accountRotating.value = false;
			// A pass the rotation held off.
			if (!rotated) void rotation.run();
		}
		// New grants and membership wraps; private vaults are due to rotate.
		if (!rotated) return;
		await useItemsStore()
			.load()
			.catch(() => {});
		// The server dropped the emergency wraps of the old key: upload them
		// for the new one right away (a failure: the next unlock tries again).
		await useEmergencyStore()
			.refresh()
			.catch(() => {});
	}

	// Whether the server's active key is `id` with public key `key`, asked a
	// few times.
	async function serverHolds(id: number, key: Uint8Array) {
		for (const wait of CHECK_WAITS) {
			await new Promise((resolve) => setTimeout(resolve, wait));
			const now = await keysApi.getMyKeys().catch(() => null);
			if (
				now?.keyId === id &&
				vaultApi.toB64(now.publicKey) === vaultApi.toB64(key)
			)
				return true;
		}
		return false;
	}

	// `true` once the new key is the open one.
	async function rotateAccount(
		active: number,
		activePublic: Uint8Array,
		masterPassword: string
	) {
		const uid = user().id;
		const release = (handle: number) =>
			void cryptoApi.releaseKey(handle).catch(() => {});
		const keys = await keysApi.getMyKeys();
		if (!keys) throw new Error('K-NF');
		if (
			keys.keyId !== keyId ||
			vaultApi.toB64(keys.publicKey) !== vaultApi.toB64(activePublic)
		)
			throw new Error('K-VER');
		if (keys.pending) throw new Error('K-PEND');
		if (keys.sealed.length) throw new Error('K-SEAL');
		const wrap = keys.wraps.find((w) => w.type === 'password');
		if (!wrap) throw new Error('K-NF');
		// Checked against the key open here; the open key is not touched.
		release(
			await cryptoApi
				.openSealedAccount(
					uid,
					keyId,
					'password',
					masterPassword,
					wrap,
					activePublic
				)
				.catch((error: unknown) => {
					throw (error as Error).message === 'DECRYPT_FAILED'
						? new Error('WRONG_PASSWORD')
						: error;
				})
		);
		const next = keyId + 1;
		const account = await cryptoApi.setupNextAccount(
			uid,
			next,
			masterPassword
		);
		const to = account.publicKey;
		// Opened with the open key, wrapped to the new one, freed.
		const move = async (
			open: Promise<number>,
			wrapTo: (key: number) => Promise<string>
		) => {
			// Something of the own keys that the open key does not open.
			const key = await open.catch((error: unknown) => {
				throw notOpening(error)
					? new Error('ROTATE_UNREADABLE')
					: error;
			});
			try {
				return await wrapTo(key);
			} finally {
				release(key);
			}
		};
		let nextDataKeyWrap: string;
		try {
			nextDataKeyWrap = await move(
				dataKeyWrap
					? cryptoApi.unwrapUserDataKey(
							active,
							dataKeyWrap,
							uid,
							keyId
						)
					: cryptoApi.deriveUserDataKey(active),
				(dataKey) =>
					cryptoApi.wrapUserDataKey(
						dataKey,
						account.keyHandle,
						uid,
						next
					)
			);
			const envelopes = await withProof(() => keysApi.getEnvelopes());
			const grants = [];
			for (const g of envelopes.grants)
				grants.push({
					vaultId: g.vaultId,
					keyVersion: g.keyVersion,
					envelope: await move(
						cryptoApi.unwrapVaultKey(
							active,
							g.envelope,
							g.vaultId,
							g.keyVersion
						),
						(key) =>
							cryptoApi.wrapVaultKey(
								key,
								to,
								g.vaultId,
								g.keyVersion
							)
					),
				});
			const membershipKeys = [];
			for (const m of envelopes.membershipKeys)
				membershipKeys.push({
					memberId: m.memberId,
					keyId: m.keyId,
					privateWrap: await move(
						cryptoApi.unwrapMembershipKey(
							active,
							m.privateWrap,
							uid,
							m.orgId,
							m.keyId
						),
						(key) =>
							cryptoApi.wrapMembershipKey(
								key,
								to,
								uid,
								m.orgId,
								m.keyId
							)
					),
				});
			if (keyHandle !== active) throw new Error('LOCKED');
			const payload = {
				keyId: next,
				publicKey: to,
				password: account.password,
				recovery: account.recovery.map((r) => ({
					...r.wrap,
					label: r.label,
				})),
				dataKeyWrap: nextDataKeyWrap,
				grants,
				membershipKeys,
			};
			try {
				await withProof(() => keysApi.rotate(payload));
			} catch (error) {
				// A 4xx is a refusal: nothing changed. Anything else (a lost
				// answer, a proxy's 5xx after the commit) may have switched the
				// key (and dropped every proof): only the server's key tells.
				const status = (error as { status?: number }).status;
				if (status !== undefined && status >= 400 && status < 500)
					throw error;
				if (!(await serverHolds(next, to))) {
					// Neither key is sure: the next unlock opens the server's.
					rotateUnknown.value = true;
					await lock().catch(() => {});
					throw new Error('ROTATE_UNKNOWN', { cause: error });
				}
			}
		} catch (error) {
			release(account.keyHandle);
			throw error;
		}
		// The server holds the new key only: its codes must be shown, even
		// if this tab was locked meanwhile (the next unlock opens the new key).
		recoveryCodes.value = account.recovery.map((r) => r.code);
		if (keyHandle !== active) {
			// Locked (and maybe unlocked with the old key) meanwhile.
			release(account.keyHandle);
			await lock().catch(() => {});
			return false;
		}
		keyHandle = account.keyHandle;
		publicKey = to;
		keyId = next;
		dataKeyWrap = nextDataKeyWrap;
		release(active);
		// The server dropped every proof of the account (tabs sharing this
		// session may hold the old key): prove the new one before going on.
		try {
			await prove(account.keyHandle);
		} catch (error) {
			rotateUnknown.value = true;
			await lock().catch(() => {});
			throw new Error('ROTATE_UNKNOWN', { cause: error });
		}
		return true;
	}

	/// Gives up sealed key `sealedKeyId`: what only it opens stays locked for
	/// good. With the last one go the locked private vaults and their items
	/// (afterwards nothing could list or delete them); the reload then makes
	/// a new private vault if none is left. Needs a fresh session (A-RA is
	/// the caller's; a retry skips the vaults already deleted).
	async function dropSealed(sealedKeyId: number) {
		if (sealed.value.length === 1) {
			await requireFreshSession();
			for (const v of useItemsStore().locked)
				await withProof(() =>
					vaultApi.deleteVault(v.id, v.revision, true)
				).catch((error: unknown) => {
					if (errorCode(error) !== 'VA-NF') throw error;
				});
		}
		await withProof(() => keysApi.deleteSealed(sealedKeyId));
		await reloadSealed();
	}

	// Before anything is deleted that the fresh-session call after it cannot
	// undo: A-RA as the server would answer it (10 minutes, FRESH_MS there;
	// 9 here, so a minute is left until that call). Both times are the
	// server's (`Date` header of the answer), never the client clock.
	async function requireFreshSession() {
		let now = NaN;
		const { data, error } = await authClient.getSession({
			query: { disableCookieCache: true },
			fetchOptions: {
				onResponse: ({ response }) => {
					now = Date.parse(response.headers.get('date') ?? '');
				},
			},
		});
		if (error)
			throw Object.assign(new Error(error.message ?? 'SESSION'), error);
		// A missing Date header counts as stale (A-RA); the re-auth answer carries it too.
		if (
			!data ||
			!(now - new Date(data.session.createdAt).getTime() <= 9 * 60 * 1000)
		)
			throw new ApiError('A-RA', 403);
	}

	async function reloadSealed() {
		sealed.value = validSealed((await keysApi.getMyKeys())?.sealed ?? []);
		await useItemsStore().load();
	}

	function acknowledgeCodes() {
		recoveryCodes.value = [];
	}

	async function lock() {
		stopAutoLock();
		keyHandle = undefined;
		publicKey = undefined;
		sealed.value = [];
		// Data first, then the handles, then the status the UI reacts to.
		useItemsStore().clear();
		useOrgsStore().clear();
		useHealthStore().clear();
		useEmergencyStore().clear();
		useSendsStore().clear();
		useGeneratorStore().clear();
		useRecoveryStore().keyNotStored = false;
		try {
			await cryptoApi.lockAll();
		} finally {
			status.value = 'locked';
		}
	}

	function onActivity() {
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => void lock(), autoLockMinutes() * 60_000);
	}

	function onVisibility() {
		onAppState(document.visibilityState === 'hidden');
	}

	function onAppState(hidden: boolean) {
		if (hidden) hiddenAt = Date.now();
		else if (
			hiddenAt !== undefined &&
			Date.now() - hiddenAt > autoLockMinutes() * 60_000
		)
			void lock();
	}

	function startAutoLock() {
		stopAutoLock();
		onActivity();
		// A host without a page (the mobile app) feeds activity and state.
		const source = appStateSource();
		if (source) {
			const offs = [
				source.onActivity(onActivity),
				source.onState((state) => onAppState(state === 'background')),
			];
			unsubscribeAppState = () => offs.forEach((off) => off());
			return;
		}
		document.addEventListener('pointerdown', onActivity, true);
		document.addEventListener('keydown', onActivity, true);
		document.addEventListener('visibilitychange', onVisibility);
	}

	function stopAutoLock() {
		clearTimeout(idleTimer);
		unsubscribeAppState?.();
		unsubscribeAppState = undefined;
		hiddenAt = undefined;
		// The extension's service worker has no page (and no listeners).
		if (typeof document === 'undefined') return;
		document.removeEventListener('pointerdown', onActivity, true);
		document.removeEventListener('keydown', onActivity, true);
		document.removeEventListener('visibilitychange', onVisibility);
	}

	return {
		status,
		checked,
		recoveryCodes,
		keysExisted,
		keyChanged,
		rotateUnknown,
		accountRotating,
		sealed,
		init,
		reset,
		setup,
		unlock,
		unlockWithKey,
		unlockWithHandle,
		adopt,
		recover,
		changeMasterPassword,
		regenerateRecoveryCodes,
		acknowledgeCodes,
		lock,
		withProof,
		unlockedKeys,
		assertStrong,
		restoreSealed,
		dropSealed,
		rotateAccountKey,
	};
});
