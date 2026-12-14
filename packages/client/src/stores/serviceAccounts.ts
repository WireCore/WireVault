import { cryptoApi as crypto } from '../crypto/cryptoApi';
import * as api from '../lib/serviceAccountApi';
import type { ServiceAccountDto } from '../lib/serviceAccountApi';
import { uuidv7 } from '../lib/uuid';
import { fromB64, toB64 } from '../lib/vaultApi';
import { useOrgsStore } from './orgs';
import { useVaultStore } from './vault';

/// Automation service accounts: all keys are made here, in the worker; the
/// server gets public halves, wraps and the SHA-256 of a token's auth key.

// A new account's membership key is its first, like every member's.
const MEMBERSHIP_KEY_ID = 1;

const proven = <T>(action: () => Promise<T>) =>
	useVaultStore().withProof(action);
const release = (handle: number) =>
	void crypto.releaseKey(handle).catch(() => {});

// Only a holder of the org key wraps an account key to it or opens one.
function heldOrgKey(orgId: string) {
	const opened = useOrgsStore().openedOrgKey(orgId);
	if (!opened) throw new Error('SA_NO_ORG_KEY');
	return opened;
}

/// A new account: its key pair, a membership key wrapped to it, and the
/// account key wrapped to the org key held here.
export async function createServiceAccount(orgId: string, name: string) {
	const orgKey = heldOrgKey(orgId);
	const account = await crypto.newKeyPair();
	const membership = await crypto.newKeyPair();
	try {
		const privateWrap = await crypto.wrapServiceMembershipKey(
			membership.handle,
			account.publicKey,
			orgId,
			MEMBERSHIP_KEY_ID
		);
		const envelope = await crypto.wrapServiceAccountKey(
			account.handle,
			fromB64(orgKey.publicKey),
			orgId,
			orgKey.keyId
		);
		return await proven(() =>
			api.createServiceAccount(orgId, {
				name,
				publicKey: toB64(account.publicKey),
				membership: {
					publicKey: toB64(membership.publicKey),
					privateWrap,
				},
				orgWrap: { orgKeyId: orgKey.keyId, envelope },
			})
		);
	} finally {
		release(account.handle);
		release(membership.handle);
	}
}

/// A new token for `account`: its key opened from the org wrap (checked
/// against its public key), sealed to a fresh secret. Returns the token
/// `wvs_…`, which exists only here: show it once.
export async function createServiceToken(
	orgId: string,
	account: ServiceAccountDto,
	expiresAt: Date,
	name?: string
) {
	const orgKey = heldOrgKey(orgId);
	const wrap = account.orgWrap;
	if (wrap?.orgKeyId !== orgKey.keyId) throw new Error('SA_NO_WRAP');
	const handle = await crypto.unwrapServiceAccountKey(
		orgKey.handle,
		wrap.envelope,
		orgId,
		wrap.orgKeyId
	);
	try {
		if (toB64(await crypto.publicKeyOf(handle)) !== account.publicKey)
			throw new Error('SA_KEY_MISMATCH');
		const tokenId = uuidv7();
		const made = await crypto.newServiceToken(handle, tokenId);
		await proven(() =>
			api.createServiceToken(orgId, account.id, {
				tokenId,
				authKeyHash: toB64(made.authKeyHash),
				wrappedKey: made.wrappedKey,
				expiresAt: expiresAt.toISOString(),
				...(name ? { name } : {}),
			})
		);
		return made.token;
	} finally {
		release(handle);
	}
}
