import type { ItemJs } from '@wirevault/core-wasm';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { translate } from '../i18n';
import * as api from '../lib/emergencyApi';
import type {
	EmergencyKind,
	OwnedContactDto,
	TrustedContactDto,
} from '../lib/emergencyApi';
import { downloadOpened } from '../lib/attachmentDownload';
import * as orgApi from '../lib/orgApi';
import * as vaultApi from '../lib/vaultApi';
import { fromB64, type SyncDto } from '../lib/vaultApi';
import {
	openAttachments,
	useItemsStore,
	type Attachment,
	type DecryptedItem,
} from './items';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useVaultStore } from './vault';

/// The states in which the owner's wraps are uploaded or renewed.
const WRAPPABLE = ['accepted', 'ready', 'requested', 'rejected', 'granted'];

/// A vault of another account, readable through granted `view` access.
export type EmergencyVault = {
	id: string;
	name: string;
	contactId: string;
	ownerName: string;
};

/// The wraps of `contacts` that are due: none uploaded yet, or stale; only
/// to a person whose listed key the owner confirmed (`pinned`).
export const dueContacts = (
	contacts: OwnedContactDto[],
	pinned: ReadonlySet<string>
) =>
	contacts.filter(
		(c) =>
			WRAPPABLE.includes(c.state) &&
			!!c.grantee?.key &&
			pinned.has(c.id) &&
			(c.state === 'accepted' || c.stale)
	);

/// What the owner's pin holds: the person's account key as compared.
type Pin = { keyId: number; publicKey: string };
/// A contact whose listed key the owner has not confirmed: never (`new`), or
/// it differs from the confirmed one, or the pin does not open (`changed`).
export type PinState = 'new' | 'changed';
/// Where a downloadable attachment of granted `view` access comes from.
type ItemRef = {
	contactId: string;
	vaultId: string;
	grant: { envelope: string; keyVersion: number };
	itemKey: string;
	itemKeyVersion: number;
};

/// Emergency access (docs/CLIENT.md, Emergency access): the owner's
/// contacts and their wraps, the trusted person's side, the owners' vaults
/// of granted `view` access (read only, never among the own vaults) and the
/// takeover of a granted `takeover` contact.
export const useEmergencyStore = defineStore('emergency', () => {
	const contacts = ref<OwnedContactDto[]>([]);
	const trusted = ref<TrustedContactDto[]>([]);
	const loaded = ref(false);
	// Granted `view` access: the owners' vaults and their items, kept apart
	// from the own ones (no list, count, health check or export sees them).
	const vaults = ref<EmergencyVault[]>([]);
	const items = ref(new Map<string, DecryptedItem>());
	// Their attachments by item id (name, size and type opened).
	const attachments = ref(new Map<string, Attachment[]>());
	// Granted contacts whose wraps do not open with the own key (it changed):
	// the owner has to renew them.
	const outdated = ref(new Set<string>());
	// The owner's contacts whose listed key matches the confirmed pin, and
	// those that need a confirmation first.
	const pinned = ref(new Set<string>());
	const needsConfirm = ref(new Map<string, PinState>());
	// The last failed upload of the owner's wraps.
	const wrapError = ref<unknown>(null);
	// Raised by `clear`, like the items store's.
	let epoch = 0;
	let refs = new Map<string, ItemRef>();
	let running: Promise<void> | undefined;

	const vault = () => useVaultStore();
	const proven = <T>(action: () => Promise<T>) => vault().withProof(action);
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});

	async function load() {
		const mine = epoch;
		const answer = await proven(() => api.getEmergency());
		// Lists, whatever else an old server or a proxy answers.
		const data = {
			contacts: Array.isArray(answer?.contacts) ? answer.contacts : [],
			trusted: Array.isArray(answer?.trusted) ? answer.trusted : [],
		};
		if (mine === epoch) {
			contacts.value = data.contacts;
			trusted.value = data.trusted;
			loaded.value = true;
		}
		return data;
	}

	const uid = () => useSessionStore().user!.id;
	const samePin = (pin: unknown, key: Pin) =>
		(pin as Partial<Pin> | null)?.keyId === key.keyId &&
		(pin as Partial<Pin>).publicKey === key.publicKey;

	/// Which listed keys of the owner's contacts match their confirmed pin.
	/// Without the user data key (the vault not loaded yet) none counts.
	async function checkPins(list: OwnedContactDto[], mine: number) {
		const ok = new Set<string>();
		const ask = new Map<string, PinState>();
		let dataKey: number | undefined;
		try {
			dataKey = useItemsStore().userDataKey();
		} catch {
			// Checked again on the next refresh.
		}
		for (const c of list) {
			const key = c.grantee?.key;
			if (!key || !WRAPPABLE.includes(c.state) || dataKey === undefined)
				continue;
			if (!c.ownerPin) {
				ask.set(c.id, 'new');
				continue;
			}
			const pin = await crypto
				.openUserData(dataKey, 'emergency-pin', uid(), c.id, c.ownerPin)
				.catch(() => null);
			if (samePin(pin, key)) ok.add(c.id);
			else ask.set(c.id, 'changed');
		}
		if (mine !== epoch) return ok;
		pinned.value = ok;
		needsConfirm.value = ask;
		return ok;
	}

	/// The owner confirms the listed key `key` of contact `id` after comparing
	/// its fingerprint: it is pinned (sealed with the user data key, bound to
	/// the owner and the contact), then the wraps go out.
	async function confirmKey(id: string, key: Pin) {
		const pin = await crypto.sealUserData(
			useItemsStore().userDataKey(),
			'emergency-pin',
			uid(),
			id,
			{ keyId: key.keyId, publicKey: key.publicKey }
		);
		await change(() => api.putPin(id, pin));
	}

	/// Loads the state, uploads the owner's wraps that are due and opens the
	/// vaults of granted `view` access, with one sync for both. Runs on the
	/// vault page after unlock, on the emergency page and after an account
	/// key rotation; a call while one runs gets that one.
	function refresh() {
		running ??= run().finally(() => (running = undefined));
		return running;
	}

	async function run() {
		const mine = epoch;
		const data = await load();
		let synced: Promise<SyncDto> | undefined;
		const sync = () => (synced ??= proven(() => vaultApi.sync()));
		const ok = await checkPins(data.contacts, mine);
		if (dueContacts(data.contacts, ok).length) {
			const uploaded = await renew(data.contacts, ok, sync, mine);
			if (uploaded && mine === epoch) await load();
		}
		if (mine === epoch) await openGranted(data.trusted, sync, mine);
	}

	/// The own private vaults (not the data vault) with their keys at the
	/// current version; the caller frees the handles. A vault that does not
	/// open (locked, rotating without the link) stops it: the server takes
	/// only the whole set (409 K-SET).
	async function ownVaultKeys(sync: () => Promise<SyncDto>) {
		const data = await sync();
		const opened: { id: string; version: number; handle: number }[] = [];
		try {
			for (const v of data.vaults) {
				if (v.via !== 'user' || v.orgId || v.data) continue;
				const keys = await useItemsStore().openVaultKeys(v);
				if (keys?.old) release(keys.old.handle);
				if (!keys) throw new Error('EMERGENCY_VAULT_LOCKED');
				opened.push({
					id: v.id,
					version: keys.key.version,
					handle: keys.key.handle,
				});
				if (keys.key.version !== v.keyVersion)
					throw new Error('EMERGENCY_VAULT_LOCKED');
			}
		} catch (error) {
			opened.forEach((v) => release(v.handle));
			throw error;
		}
		return opened;
	}

	/// Uploads the wraps of every due contact from the open account key to
	/// the person's account key as the server lists it, once the owner
	/// confirmed that key (pin): `view` every own private vault key,
	/// `takeover` the account private key. A failure stays with its contact
	/// (`wrapError`). True if any upload went through.
	async function renew(
		list: OwnedContactDto[],
		ok: ReadonlySet<string>,
		sync: () => Promise<SyncDto>,
		mine: number
	) {
		const own = vault().unlockedKeys();
		let opened: Awaited<ReturnType<typeof ownVaultKeys>> | undefined;
		let uploaded = false;
		let failure: unknown = null;
		try {
			for (const c of dueContacts(list, ok)) {
				if (mine !== epoch) break;
				const key = c.grantee!.key!;
				const to = fromB64(key.publicKey);
				try {
					if (c.kind === 'view') {
						opened ??= await ownVaultKeys(sync);
						const wraps: {
							vaultId: string;
							keyVersion: number;
							envelope: string;
						}[] = [];
						for (const v of opened)
							wraps.push({
								vaultId: v.id,
								keyVersion: v.version,
								envelope: await crypto.wrapEmergencyVaultKey(
									v.handle,
									own.handle,
									to,
									c.id,
									v.id,
									v.version
								),
							});
						await proven(() =>
							api.putWraps(c.id, {
								granteeKeyId: key.keyId,
								vaults: wraps,
							})
						);
					} else {
						const envelope = await crypto.wrapEmergencyAccountKey(
							own.handle,
							to,
							c.id,
							own.keyId
						);
						await proven(() =>
							api.putWraps(c.id, {
								granteeKeyId: key.keyId,
								account: { envelope },
							})
						);
					}
					uploaded = true;
				} catch (error) {
					failure ??= error;
				}
			}
		} finally {
			opened?.forEach((v) => release(v.handle));
		}
		if (mine === epoch) wrapError.value = failure;
		return uploaded;
	}

	/// Opens the vaults of granted `view` contacts: each grant only with the
	/// owner's public key as `GET /emergency` lists it (sender check), never
	/// with anything the vault record says. The keys are freed at once: the
	/// vaults are read only.
	async function openGranted(
		list: TrustedContactDto[],
		sync: () => Promise<SyncDto>,
		mine: number
	) {
		const granted = new Map(
			list
				.filter(
					(c) =>
						c.kind === 'view' &&
						c.state === 'granted' &&
						c.owner.key
				)
				.map((c) => [c.id, c])
		);
		const next = {
			vaults: [] as EmergencyVault[],
			items: new Map<string, DecryptedItem>(),
			attachments: new Map<string, Attachment[]>(),
			refs: new Map<string, ItemRef>(),
			outdated: new Set<string>(),
		};
		if (granted.size) {
			const data = await sync();
			const own = vault().unlockedKeys().handle;
			for (const v of data.vaults) {
				const c =
					v.via === 'emergency' && v.emergency
						? granted.get(v.emergency.contactId)
						: undefined;
				if (!c) continue;
				let vk: number;
				try {
					vk = await crypto.unwrapEmergencyVaultKey(
						own,
						v.grant.envelope,
						fromB64(c.owner.key!.publicKey),
						c.id,
						v.id,
						v.grant.keyVersion
					);
				} catch {
					// Not from the owner's key to the own one (the own key
					// changed, or another sender): never shown.
					next.outdated.add(c.id);
					continue;
				}
				try {
					next.vaults.push({
						id: v.id,
						contactId: c.id,
						ownerName: c.owner.name || c.owner.email,
						name: await crypto
							.openVaultName(vk, v.id, v.keyVersion, v.name)
							.catch(() => translate('vault.unreadableName')),
					});
					for (const i of data.items) {
						if (
							i.vaultId !== v.id ||
							i.purgedAt ||
							i.deletedAt ||
							i.itemKey === null ||
							i.data === null ||
							i.vaultKeyVersion !== v.grant.keyVersion
						)
							continue;
						let ik: number | undefined;
						try {
							ik = await crypto.openItemKey(
								vk,
								i.itemKey,
								v.id,
								i.vaultKeyVersion
							);
							const item: ItemJs = await crypto.openItem(
								ik,
								i.data,
								i.id,
								i.itemKeyVersion,
								i.schemaVersion
							);
							next.items.set(i.id, {
								id: i.id,
								vaultId: i.vaultId,
								revision: i.revision,
								item,
								deletedAt: i.deletedAt,
								updatedAt: i.updatedAt,
								editedAt: i.editedAt,
							});
							next.refs.set(i.id, {
								contactId: c.id,
								vaultId: v.id,
								grant: v.grant,
								itemKey: i.itemKey,
								itemKeyVersion: i.itemKeyVersion,
							});
							if (i.attachments?.length)
								next.attachments.set(
									i.id,
									await openAttachments(ik, i)
								);
						} catch {
							// An item that does not open is left out.
						} finally {
							if (ik !== undefined) release(ik);
						}
					}
				} finally {
					release(vk);
				}
			}
		}
		if (mine !== epoch) return;
		vaults.value = next.vaults;
		items.value = next.items;
		attachments.value = next.attachments;
		outdated.value = next.outdated;
		refs = next.refs;
	}

	/// Downloads an attachment of granted `view` access: the vault key is
	/// opened again with the listed owner key (sender check), then the item
	/// key and the file key; every handle is freed. The server answers 404
	/// once the access ended.
	async function downloadAttachment(
		itemId: string,
		attachmentId: string,
		progress?: (share: number) => void
	) {
		const ref = refs.get(itemId);
		const found = attachments.value
			.get(itemId)
			?.find((a) => a.id === attachmentId);
		if (!ref || !found) throw new Error('ITEM_NOT_FOUND');
		if (found.sealed.itemKeyVersion !== ref.itemKeyVersion)
			throw new Error('ITEM_UNREADABLE');
		const c = trusted.value.find(
			(x) =>
				x.id === ref.contactId &&
				x.kind === 'view' &&
				x.state === 'granted'
		);
		if (!c?.owner.key) throw new Error('EM-STATE');
		const handles: number[] = [];
		try {
			const vk = await crypto.unwrapEmergencyVaultKey(
				vault().unlockedKeys().handle,
				ref.grant.envelope,
				fromB64(c.owner.key.publicKey),
				c.id,
				ref.vaultId,
				ref.grant.keyVersion
			);
			handles.push(vk);
			const ik = await crypto.openItemKey(
				vk,
				ref.itemKey,
				ref.vaultId,
				ref.grant.keyVersion
			);
			handles.push(ik);
			const meta = await crypto.openAttachmentMeta(
				ik,
				found.sealed.meta,
				itemId,
				attachmentId
			);
			handles.push(meta.fileKeyHandle);
			return await downloadOpened(
				crypto,
				meta,
				itemId,
				attachmentId,
				found.sealed.size,
				proven,
				progress
			);
		} finally {
			handles.forEach(release);
		}
	}

	// Every change reads the state again (and renews or opens what is due);
	// a failure there does not make the change itself fail.
	async function change(action: () => Promise<unknown>) {
		await proven(action);
		// A run that started before the change would not see it.
		await running?.catch(() => {});
		await refresh().catch(() => {});
	}

	const invite = (email: string, kind: EmergencyKind, waitDays: number) =>
		change(() => api.invite({ email: email.trim(), kind, waitDays }));
	/// The owner revokes; the person declines an invitation or leaves.
	const end = (id: string) => change(() => api.end(id));
	const accept = (id: string) => change(() => api.step(id, 'accept'));
	const request = (id: string) => change(() => api.step(id, 'request'));
	const reject = (id: string) => change(() => api.step(id, 'reject'));
	const approve = (id: string) => change(() => api.step(id, 'approve'));

	/// The orgs whose org key no other manager holds: after a takeover nobody
	/// could approve their org recovery, so they stay unreadable for good.
	/// Each org is checked on its own; one whose members do not load is named
	/// in `unchecked`.
	async function soleKeyOrgs() {
		const me = uid();
		const sole: string[] = [];
		const unchecked: string[] = [];
		for (const o of useOrgsStore().orgs) {
			if (!o.orgKey?.grant) continue;
			try {
				const members = await proven(() => orgApi.listMembers(o.id));
				if (
					!members.some(
						(m) =>
							m.userId !== me &&
							!m.service &&
							m.role !== 'member' &&
							m.orgKeyGranted
					)
				)
					sole.push(o.name);
			} catch {
				unchecked.push(o.name);
			}
		}
		return { sole, unchecked };
	}

	/// Sets a new master password for the owner's account of the granted
	/// `takeover` contact `id`. The wrap opens only with the owner's public key
	/// as the key routes list it, and only to the key of that public key. The
	/// new password wrap is opened here before it goes out (the server cannot
	/// check it, and the old wraps go): TAKEOVER_VERIFY if it does not open to
	/// the same key, and nothing is sent. A-RA reaches the caller, which signs
	/// in again and calls once more.
	async function takeover(id: string, password: string) {
		const data = await load();
		const c = data.trusted.find((x) => x.id === id);
		const key = c?.owner.key;
		const wrap = c?.account;
		if (
			!c ||
			c.kind !== 'takeover' ||
			c.state !== 'granted' ||
			!key ||
			!wrap
		)
			throw new Error('EM-STATE');
		// The wrap must be of the owner's active key, as the key routes say.
		if (wrap.keyId !== key.keyId) throw new Error('KEY_MISMATCH');
		await vault().assertStrong(password, c.owner);
		const ownerPublic = fromB64(key.publicKey);
		const owner = await crypto
			.unwrapEmergencyAccountKey(
				vault().unlockedKeys().handle,
				wrap.envelope,
				ownerPublic,
				c.id,
				wrap.keyId
			)
			.catch((error: unknown) => {
				// Not to the own key (it changed since the owner's upload):
				// the owner has to renew it. KEY_MISMATCH stays as it is.
				if ((error as Error).message !== 'DECRYPT_FAILED') throw error;
				outdated.value = new Set([...outdated.value, c.id]);
				throw new Error('EMERGENCY_KEYS_OUTDATED');
			});
		try {
			const next = await crypto.rewrapPassword(
				owner,
				c.owner.userId,
				wrap.keyId,
				password
			);
			release(
				await crypto
					.openSealedAccount(
						c.owner.userId,
						wrap.keyId,
						'password',
						password,
						next,
						ownerPublic
					)
					.catch(() => {
						throw new Error('TAKEOVER_VERIFY');
					})
			);
			await proven(async () => {
				const challenge = await api.takeoverChallenge(c.id);
				const tag = await crypto.proveKeyPossession(
					owner,
					challenge.serverPublicKey,
					challenge.nonce
				);
				await api.takeover(c.id, {
					challengeId: challenge.id,
					tag,
					password: next,
				});
			});
		} finally {
			release(owner);
		}
		await refresh().catch(() => {});
	}

	/// On lock and sign-out: nothing of another account stays in memory.
	function clear() {
		epoch++;
		contacts.value = [];
		trusted.value = [];
		loaded.value = false;
		vaults.value = [];
		items.value = new Map();
		attachments.value = new Map();
		outdated.value = new Set();
		pinned.value = new Set();
		needsConfirm.value = new Map();
		refs = new Map();
		wrapError.value = null;
	}

	return {
		contacts,
		trusted,
		loaded,
		vaults,
		items,
		attachments,
		outdated,
		pinned,
		needsConfirm,
		wrapError,
		load,
		refresh,
		confirmKey,
		downloadAttachment,
		invite,
		end,
		accept,
		request,
		reject,
		approve,
		soleKeyOrgs,
		takeover,
		clear,
	};
});
