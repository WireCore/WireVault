import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
import * as keysApi from '../lib/keysApi';
import type { PendingKey } from '../lib/keysApi';
import type { MemberDto } from '../lib/orgApi';
import * as api from '../lib/recoveryApi';
import type { RecoveryRequestDto } from '../lib/recoveryApi';
import { fromB64 } from '../lib/vaultApi';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useVaultStore } from './vault';

const mismatch = () => new Error('RECOVERY_MISMATCH');

/// Account recovery through an org: the member's request and an owner's or
/// admin's approval.
export const useRecoveryStore = defineStore('recovery', () => {
	// The pending key seen at the last unlock with the active key: the
	// "was that you?" banner.
	const pending = ref<PendingKey | null>(null);

	const vault = () => useVaultStore();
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
		const userId = useSessionStore().user!.id;
		const keyId = keys.keyId + 1;
		const account = await crypto.setupAccount(userId, keyId, password);
		let dataKey: number | undefined;
		try {
			dataKey = await crypto.newSymmetricKey();
			const dataKeyWrap = await crypto.wrapUserDataKey(
				dataKey,
				account.publicKey,
				userId,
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
		for (const orgId of orgIds)
			// The wait view shows which org has no open request.
			await api.requestRecovery(orgId, keyId).catch(() => {});
		vault().recoveryCodes = account.recovery.map((r) => r.code);
	}

	async function cancelPending() {
		await vault()
			.withProof(() => keysApi.cancelPending())
			.catch((error: unknown) => {
				// K-PEND: no key waits any more (cancelled on another device).
				if (errorCode(error) !== 'K-PEND') throw error;
			});
		pending.value = null;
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

	return { pending, requestThroughOrgs, cancelPending, approve };
});
