import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
import * as keysApi from '../lib/keysApi';
import type { PendingKey } from '../lib/keysApi';
import type { MemberDto } from '../lib/orgApi';
import * as api from '../lib/recoveryApi';
import type { RecoveryRequestDto } from '../lib/recoveryApi';
import { fromB64, toB64 } from '../lib/vaultApi';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useVaultStore } from './vault';

const mismatch = () => new Error('RECOVERY_MISMATCH');

/// The public key this device generated for the pending key (base64).
export type OwnPendingKey = { keyId: number; publicKey: string };
const storageKey = (userId: string) => `wirevault.recoveryKey.${userId}`;

/// Account recovery through an org: the member's request and an owner's or
/// admin's approval.
export const useRecoveryStore = defineStore('recovery', () => {
	// The pending key seen at the last unlock with the active key: the
	// "was that you?" banner.
	const pending = ref<PendingKey | null>(null);

	// Why a request of the last run failed, by org id; gone after a reload.
	const requestErrors = ref(new Map<string, unknown>());
	// The last run could not store the generated key on this device: the
	// wait view says so after the codes.
	const keyNotStored = ref(false);

	const vault = () => useVaultStore();
	const userId = () => useSessionStore().user!.id;
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});

	/// A new account key (active key id + 1) for `password` with a new random
	/// data key, stored as pending, and a request to each org in `orgIds`. A
	/// refused request does not stop the others: the pending key is stored
	/// and its codes must be shown. A-RA on the pending key reaches the
	/// caller, which signs in again and calls once more.
	async function requestThroughOrgs(password: string, orgIds: string[]) {
		await vault().assertStrong(password);
		const keys = await keysApi.getMyKeys();
		if (!keys) throw new Error('K-NF');
		const uid = userId();
		const keyId = keys.keyId + 1;
		const account = await crypto.setupAccount(uid, keyId, password);
		let dataKey: number | undefined;
		try {
			dataKey = await crypto.newSymmetricKey();
			const dataKeyWrap = await crypto.wrapUserDataKey(
				dataKey,
				account.keyHandle,
				uid,
				keyId
			);
			await keysApi.setPending({
				keyId,
				publicKey: account.publicKey,
				password: account.password,
				recovery: account.recovery.map((r) => ({
					...r.wrap,
					label: r.label,
				})),
				dataKeyWrap,
			});
		} finally {
			release(account.keyHandle);
			if (dataKey !== undefined) release(dataKey);
		}
		// The fingerprint the member reads out comes from here, never from
		// the server: a substituted pending key must not match. Storage
		// full or blocked: the codes still show, then the wait view says that
		// this device cannot compare the fingerprint.
		try {
			localStorage.setItem(
				storageKey(uid),
				JSON.stringify({ keyId, publicKey: toB64(account.publicKey) })
			);
			keyNotStored.value = false;
		} catch {
			keyNotStored.value = true;
		}
		requestErrors.value = new Map();
		for (const orgId of orgIds)
			await requestOrg(orgId, keyId).catch(() => {});
		vault().recoveryCodes = account.recovery.map((r) => r.code);
	}

	async function requestOrg(orgId: string, keyId: number) {
		try {
			await api.requestRecovery(orgId, keyId);
			requestErrors.value.delete(orgId);
		} catch (error) {
			requestErrors.value.set(orgId, error);
			throw error;
		}
	}

	/// Asks `orgId` again for this device's pending key (A-RA reaches the
	/// caller).
	async function retryRequest(orgId: string) {
		const own = ownPendingKey();
		if (!own) throw new Error('K-PEND');
		await requestOrg(orgId, own.keyId);
	}

	function ownPendingKey(): OwnPendingKey | null {
		try {
			const own = JSON.parse(
				localStorage.getItem(storageKey(userId())) ?? 'null'
			) as Partial<OwnPendingKey> | null;
			return typeof own?.keyId === 'number' &&
				typeof own.publicKey === 'string'
				? { keyId: own.keyId, publicKey: own.publicKey }
				: null;
		} catch {
			return null;
		}
	}

	/// Once the key is active or no longer pending.
	function forgetPendingKey() {
		localStorage.removeItem(storageKey(userId()));
	}

	async function cancelPending() {
		await vault()
			.withProof(() => keysApi.cancelPending())
			.catch((error: unknown) => {
				// K-PEND: no key waits any more (cancelled on another device).
				if (errorCode(error) !== 'K-PEND') throw error;
			});
		pending.value = null;
		forgetPendingKey();
	}

	/// Wraps the member's membership key, opened from its recovery wrap with
	/// the org key this client opened, to the account key the request names.
	/// `listed` is the member as the members list shows them: the opened key
	/// must be the listed one, else RECOVERY_MISMATCH and nothing is sent.
	async function approve(
		orgId: string,
		request: RecoveryRequestDto,
		listed: MemberDto | undefined
	) {
		// Never the own request: someone else has to vouch for this account.
		if (request.userId === userId()) throw new Error('RC-SELF');
		const orgKey = useOrgsStore().openedOrgKey(orgId);
		const key = request.membershipKey;
		if (
			!orgKey ||
			orgKey.keyId !== request.recovery.orgKeyId ||
			listed?.memberId !== request.memberId ||
			listed.userId !== request.userId ||
			listed.key?.keyId !== key.keyId ||
			listed.key.publicKey !== key.publicKey
		)
			throw mismatch();
		const handle = await useOrgsStore()
			.openKey(
				() =>
					crypto.unwrapMembershipRecovery(
						orgKey.handle,
						request.recovery.envelope,
						orgId,
						orgKey.keyId,
						request.memberId,
						key.keyId
					),
				listed.key.publicKey
			)
			.catch(() => {
				throw mismatch();
			});
		try {
			const privateWrap = await crypto.wrapMembershipKey(
				handle,
				fromB64(request.userKey.publicKey),
				request.userId,
				orgId,
				key.keyId
			);
			await vault().withProof(() => api.approve(request.id, privateWrap));
		} finally {
			release(handle);
		}
	}

	return {
		pending,
		requestErrors,
		keyNotStored,
		requestThroughOrgs,
		retryRequest,
		ownPendingKey,
		forgetPendingKey,
		cancelPending,
		approve,
	};
});
