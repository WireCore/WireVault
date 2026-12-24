import { errorCode } from '@wirevault/client/lib/errors';
import { targetVault } from '@wirevault/client/model';
import {
	useItemsStore,
	type DecryptedItem,
} from '@wirevault/client/stores/items';
import { useVaultStore } from '@wirevault/client/stores/vault';
import type { FieldJs } from '@wirevault/core-wasm';
import { fieldsOf } from '@wirevault/ui/itemText';
import { watch } from 'vue';
import { credentials } from '../../modules/autofill/credentials';
import { device } from '../../modules/device';
import { applySaved, fillOf, urlsOf, type UrlField } from './autofill';
import { biometric } from './biometric';
import { compat } from './compat';
import { onAccountGone } from './connection';
import {
	passkeysFor,
	saveTargets,
	withPasskey,
	type PasskeyValue,
} from './passkeys';
import { vaultData } from './vaultData';
import { initials } from './vaultList';

// The iOS credential provider extension (modules/autofill/ios-extension,
// unverified: no Mac) cannot reach the vault: the app hands it a small list
// in the App Group's Keychain that only Face ID opens, and only while
// "Mit Fingerabdruck entsperren" (Face ID on iOS) is on, the same trust the
// biometric unlock already gives the phone (docs/mobile.md, "iOS"). Passkeys
// the extension made wait there until the app saves them at the next unlock.

export type HandoverPasskey = Pick<
	PasskeyValue,
	| 'credentialId'
	| 'rpId'
	| 'userHandle'
	| 'userName'
	| 'userDisplayName'
	| 'privateKey'
	| 'createdAt'
>;

/// A login as the extension reads it (Vault.swift): no notes, no other fields.
export type HandoverLogin = {
	id: string;
	initials: string;
	title: string;
	username: string;
	password: string;
	urls: UrlField[];
	passkeys: HandoverPasskey[];
};

export type Handover = { boot: string; logins: HandoverLogin[] };

const handoverPasskey = (v: PasskeyValue): HandoverPasskey => ({
	credentialId: v.credentialId,
	rpId: v.rpId,
	userHandle: v.userHandle,
	userName: v.userName,
	userDisplayName: v.userDisplayName,
	privateKey: v.privateKey,
	createdAt: v.createdAt,
});

/// What the extension may offer: logins with a password, and every item's
/// passkeys, outside the trash. `boot`: the phone's boot now; after a
/// restart the extension wants the app unlocked with the master password.
export function handoverOf(
	items: Iterable<DecryptedItem>,
	boot: string
): Handover {
	const logins: HandoverLogin[] = [];
	for (const entry of items) {
		if (entry.deletedAt) continue;
		const passkeys = fieldsOf(entry.item)
			.filter((f: FieldJs) => f.type === 'passkey' && f.value)
			.map((f) => handoverPasskey(f.value as PasskeyValue));
		const fill = fillOf(entry.item);
		const password = entry.item.type === 'login' ? fill.password : '';
		if (!password && !passkeys.length) continue;
		logins.push({
			id: entry.id,
			initials: initials(entry.item.title),
			title: entry.item.title,
			username: fill.username,
			password,
			urls: urlsOf(entry.item),
			passkeys,
		});
	}
	return { boot, logins };
}

/// The system's passkey list for QuickType: [credentialId, rpId, userName,
/// userHandle, item id].
export const identitiesOf = (handover: Handover) =>
	handover.logins.flatMap((l) =>
		l.passkeys.map(
			(p) =>
				[p.credentialId, p.rpId, p.userName, p.userHandle, l.id] as [
					string,
					string,
					string,
					string,
					string,
				]
		)
	);

type Items = Pick<
	ReturnType<typeof useItemsStore>,
	'items' | 'vaults' | 'shared' | 'create' | 'save'
>;

/// Saves the extension's new passkeys: each into the first writable login
/// of its site with room, else a new login in the default vault (the
/// Android sheet's default); one already in the vault is skipped, so a save
/// that stopped halfway can run again.
export async function savePending(items: Items, pending: HandoverPasskey[]) {
	for (const p of pending) {
		const ids = [p.credentialId];
		if (passkeysFor(items.items.values(), { rpId: p.rpId, ids }).length)
			continue;
		const value: PasskeyValue = {
			...p,
			createdAt: new Date(p.createdAt).toISOString(),
			algorithm: -7,
			signCount: 0,
			discoverable: true,
		};
		const origin = `https://${p.rpId}`;
		const [entry] = saveTargets(items.items.values(), items, origin, false);
		if (entry) {
			await items.save(
				{ ...entry, item: withPasskey(entry.item, value) },
				entry.item
			);
			continue;
		}
		const vault = targetVault(items.vaults);
		if (!vault)
			throw Object.assign(new Error('VAULT_NOT_FOUND'), {
				code: 'VAULT_NOT_FOUND',
			});
		const draft = await items.create('login', vault);
		const item = withPasskey(
			applySaved(draft.item, {
				title: p.rpId,
				url: origin,
				username: p.userName,
			}),
			value
		);
		await items.save({ ...draft, item }, item);
	}
}

const pendingOf = (api: NonNullable<typeof credentials>) =>
	JSON.parse(api.pending() ?? '[]') as HandoverPasskey[];

/// While unlocked with the items loaded and writable: the extension's
/// passkeys into the vault, also when Face ID unlock went off meanwhile (the
/// site holds them already); dropped only once saved. Then the hand-over:
/// a fresh one while unlocked, none without Face ID unlock; locked, the last
/// one stays (the extension asks Face ID itself).
export async function sync() {
	if (!credentials) return;
	const ready =
		useVaultStore().status === 'unlocked' && vaultData.state === 'done';
	const items = useItemsStore();
	if (ready && !compat.readOnly) {
		const pending = pendingOf(credentials);
		await savePending(items, pending);
		credentials.dropPending(pending.map((p) => p.credentialId));
	}
	if (!biometric.enabled) return credentials.clear();
	const boot = device.bootId();
	if (!ready || !boot) return;
	const handover = handoverOf(items.items.values(), boot);
	await credentials.store(JSON.stringify(handover), identitiesOf(handover));
}

/// A failed sync leaves a trace without values: the error's code or name.
function warn(error: unknown) {
	// eslint-disable-next-line no-console -- the code only, never a value
	console.warn(
		'credentials sync',
		errorCode(error) ?? (error as Error)?.name
	);
}

let started = false;
let timer: ReturnType<typeof setTimeout> | undefined;
// One sync after the other: two at once could save a passkey twice.
let syncing: Promise<void> = Promise.resolve();

/// Once (iOS only): keeps the hand-over in step with the vault.
export function startCredentials() {
	if (started || !credentials) return;
	started = true;
	const api = credentials;
	onAccountGone(async () => {
		await api.clear();
		api.dropPending(pendingOf(api).map((p) => p.credentialId));
	});
	watch(
		() => [
			useVaultStore().status,
			biometric.enabled,
			vaultData.state,
			useItemsStore().items,
		],
		() => {
			clearTimeout(timer);
			// A burst of changes (a sync) writes once.
			timer = setTimeout(() => {
				syncing = syncing.then(sync).catch(warn);
			}, 500);
		},
		{ deep: 2 }
	);
}
