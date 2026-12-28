import type {
	DataRecordJs,
	ItemJs,
	VaultFoldersJs,
} from '@wirevault/core-wasm';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { translate } from '../i18n';
import * as attachmentApi from '../lib/attachmentApi';
import { downloadOpened } from '../lib/attachmentDownload';
import { ApiError, errorCode } from '../lib/errors';
import { safeFileName } from '../lib/fileName';
import { isImageData } from '../lib/imageData';
import { onlineOnly, unreachable } from '../lib/offlineCache';
import {
	pendingStore,
	queueUp,
	withPending,
	type PendingEntry,
	type PendingStore,
} from '../lib/pendingQueue';
import { pathOf, subtree, type Node } from '../lib/tree';
import { uuidv7 } from '../lib/uuid';
import * as api from '../lib/vaultApi';
import * as orgApi from '../lib/orgApi';
import { fromB64 } from '../lib/vaultApi';
import { canWrite } from '../model';
import type {
	ItemDto,
	ItemFields,
	ItemGrantEnvelopeDto,
	MetaDto,
	OrgMetaDto,
	OrgDto,
	PersonDto,
	SharedItemDto,
	VaultDto,
	VaultRole,
	WireCloudState,
} from '../lib/vaultApi';
import type { MemberDto } from '../lib/orgApi';
import { useDataStore } from './data';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useRotationStore } from './rotation';
import { useTeamsStore } from './teams';
import { useVaultStore } from './vault';

export type Meta = {
	folderId: string | null;
	tags: string[];
	favorite: boolean;
	lastUsedAt: string | null;
	// Ids of own collections (records of the own data vault).
	collections: string[];
};
/// What an item's vault shares about it, under its item key: collections of
/// the vault's org and the folder of the vault it lies in (null: the top
/// level; `placeOf` checks that it exists). Unknown keys of later clients
/// are kept beside these.
export type OrgMeta = { collections: string[]; folderId: string | null };
export type DecryptedItem = {
	id: string;
	vaultId: string;
	// 0 for a draft that was never saved.
	revision: number;
	item: ItemJs;
	deletedAt: string | null;
	updatedAt: string;
	// The last save of the content; unset for a draft.
	editedAt?: string;
};
/// An attachment of an item: name, size (plaintext bytes) and type from its
/// sealed metadata, `null` (and `mime` empty) when that does not open (it
/// can still be deleted). `sealed`: as the server stores it.
export type Attachment = {
	id: string;
	createdAt: string;
	name: string | null;
	size: number | null;
	mime: string;
	sealed: { size: number; meta: string; itemKeyVersion: number };
};
/// What an upload does right now: sealing (`share` 0 to 1), then sending.
export type UploadProgress = (
	phase: 'sealing' | 'sending',
	share?: number
) => void;
export type VaultInfo = {
	id: string;
	name: string;
	// The picture, a data URL.
	icon?: string | null;
	// The folder tree as stored (circles and missing parents: `lib/tree`);
	// empty and marked when it does not open here, then it cannot change.
	folders: Node[];
	foldersUnreadable: boolean;
	role: string;
	revision: number;
	keyVersion: number;
	// null: a private vault.
	orgId: string | null;
	// The vault key should be rotated (a reader lost access).
	keyStale: boolean;
	// Someone who could read the vault lost access at this time.
	exposedAt: string | null;
	// A rotation to `keyVersion` runs (`by` is a user id).
	rotating: VaultDto['rotating'];
	// `wirecloud` mode: WireCloud suspended its org or the private area; it
	// stays readable, writes get 409 WC-SUS.
	suspended?: boolean;
};
/// An item that does not open: trash and purge need only its revision.
export type UnreadableItem = {
	vaultId: string;
	revision: number;
	deletedAt: string | null;
};
/// A private vault whose grant only a sealed account key opens; `data`: the
/// own data vault.
export type LockedVault = {
	id: string;
	revision: number;
	items: number;
	data?: boolean;
};
/// A template or collection record of a data vault.
export type DataRecordEntry = {
	id: string;
	vaultId: string;
	revision: number;
	deletedAt: string | null;
	record: DataRecordJs;
};
export type Folder = {
	id: string;
	parentId: string | null;
	name: string;
	revision: number;
};

/// An item shared with the user through an item grant ("shared with me"):
/// the role it gives, the org of the item's vault (null: a private vault)
/// and who wrapped the grant that opened it (a user id), with the name and
/// the public key the key routes list for them (to show its fingerprint).
export type SharedInfo = {
	role: 'read' | 'write';
	orgId: string | null;
	sharedBy: string;
	sharer: { name: string; email: string; publicKey: string };
};
/// Whom to share an item with: a member or team of the item vault's org, or
/// (an item of a private vault) a person of the own orgs (`people`).
export type ShareTarget =
	| { granteeType: 'member'; granteeId: string }
	| { granteeType: 'team'; granteeId: string }
	| { granteeType: 'user'; granteeId: string };

/// What `save` returns; `conflicts` names the fields that changed on both sides
/// after a merge (mine won, theirs stays in the history).
export type SavedItem = DecryptedItem & { conflicts?: string[] };

const SCHEMA_VERSION = 1;
const FIRST_VERSION = 1;
const MAX_TAGS = 50;
const MAX_TAG_CHARS = 64;
const MAX_FOLDER_NAME = 200;
const MAX_FOLDER_DEPTH = 20;
// The server's limit for a sealed `ItemUserMeta`.
const MAX_SEALED_META = 4096;
// What the core says when a folder tree itself does not open.
const TREE_UNREADABLE = [
	'DECRYPT_FAILED',
	'INVALID_ENVELOPE',
	'ITEM_INVALID',
	'ITEM_TOO_LARGE',
];
const NO_META: Meta = {
	folderId: null,
	tags: [],
	favorite: false,
	lastUsedAt: null,
	collections: [],
};

// A JSON round trip drops `undefined` (wasm would read it as null) and turns
// reactive proxies into plain objects the worker can receive.
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const strings = (list: unknown) =>
	Array.isArray(list) ? list.filter((t) => typeof t === 'string') : [];

const parseMeta = (value: unknown): Meta => {
	const m = (value ?? {}) as Partial<Meta>;
	return {
		folderId: typeof m.folderId === 'string' ? m.folderId : null,
		tags: strings(m.tags),
		favorite: m.favorite === true,
		lastUsedAt: typeof m.lastUsedAt === 'string' ? m.lastUsedAt : null,
		collections: strings(m.collections),
	};
};

const NO_ORG_META: OrgMeta = { collections: [], folderId: null };

// Spread first: unknown keys stay for the next write.
const parseOrgMeta = (value: unknown): OrgMeta => {
	const m = (value ?? {}) as Partial<OrgMeta>;
	return {
		...m,
		collections: strings(m.collections),
		folderId: typeof m.folderId === 'string' ? m.folderId : null,
	};
};

/// What a caller makes of a vault's folders.
export type FolderChange = (folders: Node[]) => Node[];

/// `tree` with its folders changed; unknown keys of the tree and of each
/// folder stay. The core checks number, names and ids; circles and depth
/// are checked here, only for folders that moved: what others wrote must
/// not block a change.
function changeTree(tree: VaultFoldersJs, change: FolderChange) {
	const old = new Map(tree.folders.map((f) => [f.id, f]));
	const folders = change(clean(tree.folders)).map((f) => ({
		...old.get(f.id),
		...f,
	}));
	const moved = new Set<string>();
	for (const { id, parentId } of folders) {
		if (!parentId || parentId === old.get(id)?.parentId) continue;
		const branch = subtree(id, folders);
		if (branch.has(parentId)) throw new Error('FOLDER_CYCLE');
		for (const f of branch) moved.add(f);
	}
	for (const id of moved)
		if (pathOf(id, folders).length > MAX_FOLDER_DEPTH)
			throw new Error('FOLDER_TOO_DEEP');
	return clean({ ...tree, folders });
}

export type KeyRef = { handle: number; version: number };
// `orgId`: the org whose membership, team or org key opened the vault key;
// null for the user key. `teamId`: the team whose key opened it. Taken from
// how it opened, never from the server's labels.
export type VaultKeyRef = KeyRef & {
	orgId: string | null;
	teamId: string | null;
};
/// A vault key and, while a rotation runs, the old version's key of the same
/// path (`rotating.fromGrant`). `linked`: the new key came from the vault key
/// link, opened with the old key; only then may it be rotated with.
export type OpenedVaultKeys = {
	key: VaultKeyRef;
	old?: KeyRef;
	linked: boolean;
};
// `writable`: the key may seal (new items, names, grants, saves): the vault
// does not rotate, or the key came from the vault key link.
type StoredVaultKey = VaultKeyRef & { writable: boolean };
// `vaultVersion`: the vault key version the item key is sealed under.
type ItemKeyRef = KeyRef & { vaultVersion?: number };

/// The attachments of a sync item, opened with its item key `ik`. One
/// that does not open is listed without a name.
export const openAttachments = (
	ik: number,
	i: Pick<ItemDto, 'id' | 'itemKeyVersion' | 'attachments'>
) =>
	Promise.all(
		(i.attachments ?? []).map(async (a): Promise<Attachment> => {
			const sealed = {
				size: a.size,
				meta: a.meta,
				itemKeyVersion: a.itemKeyVersion,
			};
			try {
				if (a.itemKeyVersion !== i.itemKeyVersion)
					throw new Error('UNREADABLE');
				const meta = await crypto.openAttachmentMeta(
					ik,
					a.meta,
					i.id,
					a.id
				);
				void crypto.releaseKey(meta.fileKeyHandle).catch(() => {});
				return {
					id: a.id,
					createdAt: a.createdAt,
					name: safeFileName(meta.name),
					size: meta.size,
					mime: meta.mime,
					sealed,
				};
			} catch {
				return {
					id: a.id,
					createdAt: a.createdAt,
					name: null,
					size: null,
					mime: '',
					sealed,
				};
			}
		})
	);

export const useItemsStore = defineStore('items', () => {
	const vaults = ref<VaultInfo[]>([]);
	const items = ref(new Map<string, DecryptedItem>());
	const unreadable = ref(new Map<string, UnreadableItem>());
	// Private vaults only a sealed account key opens.
	const locked = ref<LockedVault[]>([]);
	const folders = ref<Folder[]>([]);
	const metas = ref(new Map<string, Meta>());
	// Some own folder or meta does not open here (locked, or broken).
	const sortingUnreadable = ref(false);
	const orgMetas = ref(new Map<string, OrgMeta>());
	// By item id, oldest first; only items that have any.
	const attachments = ref(new Map<string, Attachment[]>());
	// Items shared with the user through item grants: they are in `items`
	// too, their vault is not in `vaults`.
	const shared = ref(new Map<string, SharedInfo>());
	// Items of the user's vaults whose key a revoked item grant left stale
	// (the rotation engine gives them new keys).
	const staleItems = ref(new Set<string>());
	// Data vaults are kept apart: no list, search, health check or picker
	// sees them or their records.
	const dataVaults = ref<VaultInfo[]>([]);
	const records = ref(new Map<string, DataRecordEntry>());
	// `wirecloud` mode: the private area's plan and refused orgs of the sync.
	const wirecloud = ref<WireCloudState | null>(null);
	// Internal: key handles (they live in the worker) and stored revisions.
	let vaultKeys = new Map<string, StoredVaultKey>();
	let itemKeys = new Map<string, ItemKeyRef>();
	let metaRevisions = new Map<string, number>();
	let orgMetaRevisions = new Map<string, number>();
	// The folder trees as opened, by vault id; one that does not open is
	// missing here: a write would overwrite it.
	let trees = new Map<string, { tree: VaultFoldersJs; revision: number }>();
	let lockedMetas = new Set<string>();
	// Org metas that do not open here: a write would overwrite them.
	let unreadableOrgMetas = new Set<string>();
	// Purged records of the data vaults: their ids are dead in every meta.
	let goneRecords = new Set<string>();
	let dataKey: number | undefined;
	// Raised by `clear`: a load that was running meanwhile must not fill the
	// store again after the vault was locked.
	let epoch = 0;
	// Offline edits (desktop): the queue as stored, and the fields that
	// collided when a waiting edit was merged (item id to field ids), kept
	// beside the queue (`PendingStore.conflicts`) until dismissed.
	const pending = ref<PendingEntry[]>([]);
	const conflicts = ref(new Map<string, string[]>());

	const vault = () => useVaultStore();
	const userId = () => useSessionStore().user!.id;
	const proven = <T>(action: () => Promise<T>) => vault().withProof(action);
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});

	function clear() {
		epoch++;
		// The handles are freed by `lockAll`; here they are only forgotten.
		vaults.value = [];
		items.value = new Map();
		unreadable.value = new Map();
		locked.value = [];
		lockedMetas = new Set();
		unreadableOrgMetas = new Set();
		goneRecords = new Set();
		folders.value = [];
		metas.value = new Map();
		sortingUnreadable.value = false;
		orgMetas.value = new Map();
		attachments.value = new Map();
		shared.value = new Map();
		staleItems.value = new Set();
		dataVaults.value = [];
		records.value = new Map();
		wirecloud.value = null;
		vaultKeys = new Map();
		itemKeys = new Map();
		metaRevisions = new Map();
		orgMetaRevisions = new Map();
		trees = new Map();
		dataKey = undefined;
		pending.value = [];
		conflicts.value = new Map();
	}

	// `recipient` is the verified user key or, with `org`, the own membership
	// key; `org.key` (D36) the org key of the sync with its key id.
	async function newVault(
		name: string,
		recipient: Uint8Array,
		org?: {
			id: string;
			key?: { publicKey: Uint8Array; keyId: number };
			team?: { id: string; publicKey: Uint8Array; keyId: number };
		},
		data = false,
		icon?: string | null
	) {
		const id = uuidv7();
		const key = await crypto.newSymmetricKey();
		const wrap = async (to: Uint8Array) => ({
			envelope: await crypto.wrapVaultKey(key, to, id, FIRST_VERSION),
		});
		try {
			return await proven(async () =>
				api.createVault({
					id,
					name: await crypto.sealVaultName(
						key,
						id,
						FIRST_VERSION,
						name
					),
					...(icon && {
						icon: await crypto.sealVaultIcon(
							key,
							id,
							FIRST_VERSION,
							icon
						),
					}),
					keyVersion: FIRST_VERSION,
					grant: await wrap(recipient),
					...(org && { orgId: org.id }),
					...(data && { data }),
					...(org?.key && {
						orgGrant: {
							...(await wrap(org.key.publicKey)),
							orgKeyId: org.key.keyId,
						},
					}),
					...(org?.team && {
						teamGrant: {
							...(await wrap(org.team.publicKey)),
							teamId: org.team.id,
							keyId: org.team.keyId,
						},
					}),
				})
			);
		} finally {
			release(key);
		}
	}

	// Only ever to the verified key, never one from the server.
	const createPrivateVault = (publicKey: Uint8Array) =>
		newVault(translate('vault.defaultName'), publicKey);

	/// A new vault, private or of `orgId`, then a reload. With D36 on, the org
	/// key gets a grant too.
	async function createVault(
		name: string,
		orgId?: string,
		icon?: string | null
	) {
		if (!orgId)
			await newVault(
				name,
				vault().unlockedKeys().publicKey,
				undefined,
				false,
				icon
			);
		else {
			const org = useOrgsStore().orgs.find((o) => o.id === orgId);
			const own = useOrgsStore().membershipHandle(orgId);
			const orgKey = org?.policy.adminsSeeAllVaults ? org.orgKey : null;
			if (!org || own === undefined || orgKey === undefined)
				throw new Error('ORG_NOT_READY');
			// The own grant goes to the opened membership key, not the sync's.
			await newVault(
				name,
				await crypto.publicKeyOf(own),
				{
					id: orgId,
					key: orgKey
						? {
								publicKey: fromB64(orgKey.publicKey),
								keyId: orgKey.keyId,
							}
						: undefined,
				},
				false,
				icon
			);
		}
		await load();
	}

	/// For the data store only: the data vault of the user or of `orgId`,
	/// granted to the own account or membership key, never to the org key.
	/// An org's is shared with the all-members team in the same request, so
	/// only while that team's key is open here and not stale
	/// (TEAM_KEY_NOT_READY otherwise). The caller reloads.
	async function createDataVault(orgId?: string) {
		let recipient = vault().unlockedKeys().publicKey;
		let org: Parameters<typeof newVault>[2];
		if (orgId) {
			const own = useOrgsStore().membershipHandle(orgId);
			if (own === undefined) throw new Error('ORG_NOT_READY');
			const all = useTeamsStore()
				.teams(orgId)
				.find((t) => t.kind === 'all');
			// Open here: the public key of the sync is verified.
			if (all?.status !== 'ready' || !all.key || all.key.stale)
				throw new Error('TEAM_KEY_NOT_READY');
			recipient = await crypto.publicKeyOf(own);
			org = {
				id: orgId,
				team: {
					id: all.id,
					publicKey: fromB64(all.key.publicKey),
					keyId: all.key.keyId,
				},
			};
		}
		// The name means nothing: nobody sees it.
		await newVault('data', recipient, org, true);
	}

	/// The key a vault's writes are sealed under: during a rotation only the
	/// one from the vault key link, never a grant the server could have made.
	function writeKey(vaultId: string) {
		const key = vaultKeys.get(vaultId);
		if (!key) throw new Error('VAULT_NOT_FOUND');
		if (!key.writable) throw new Error('ROTATION_KEY_MISSING');
		return key;
	}

	/// Gives a team of the vault's org access: the vault key is wrapped to the
	/// team key the sync names (the server checks it is the current one), never
	/// to a stale one.
	async function grantTeam(vaultId: string, teamId: string, role: VaultRole) {
		const orgId = vaults.value.find((v) => v.id === vaultId)?.orgId;
		if (!orgId) throw new Error('VAULT_NOT_FOUND');
		const key = writeKey(vaultId);
		const team = useTeamsStore()
			.teams(orgId)
			.find((t) => t.id === teamId);
		if (!team?.key) throw new Error('T-NK');
		// A former holder may still have a stale key: wait for its rotation.
		if (team.key.stale) throw new Error('RO-ORD');
		const envelope = await crypto.wrapVaultKey(
			key.handle,
			fromB64(team.key.publicKey),
			vaultId,
			key.version
		);
		return proven(() =>
			api.createGrant(vaultId, {
				teamId,
				role,
				keyVersion: key.version,
				envelope,
			})
		);
	}

	/// `manage`: the secrets of an exposed vault were changed.
	async function clearExposure(vaultId: string) {
		await proven(() => api.clearExposure(vaultId));
		const info = vaults.value.find((v) => v.id === vaultId);
		if (info) info.exposedAt = null;
	}

	/// Gives the member of the vault's org access: the vault key is wrapped to
	/// the membership key from the org's member list, named by its key id (409
	/// M-VER once the member rotated it).
	async function grant(vaultId: string, memberId: string, role: VaultRole) {
		const orgId = vaults.value.find((v) => v.id === vaultId)?.orgId;
		if (!orgId) throw new Error('VAULT_NOT_FOUND');
		const key = writeKey(vaultId);
		const member = (await proven(() => orgApi.listMembers(orgId))).find(
			(m) => m.memberId === memberId
		);
		if (!member?.key) throw new Error('M-NK');
		const membershipKeyId = member.key.keyId;
		const envelope = await crypto.wrapVaultKey(
			key.handle,
			fromB64(member.key.publicKey),
			vaultId,
			key.version
		);
		return proven(() =>
			api.createGrant(vaultId, {
				memberId,
				membershipKeyId,
				role,
				keyVersion: key.version,
				envelope,
			})
		);
	}

	/// A new name, a new picture (null: none) or both.
	async function updateVault(
		id: string,
		change: { name?: string; icon?: string | null }
	) {
		const info = vaults.value.find((v) => v.id === id);
		if (!info) throw new Error('VAULT_NOT_FOUND');
		const key = writeKey(id);
		const body: typeof change = {};
		if (change.name !== undefined)
			body.name = await crypto.sealVaultName(
				key.handle,
				id,
				key.version,
				change.name
			);
		if (change.icon !== undefined)
			body.icon =
				change.icon &&
				(await crypto.sealVaultIcon(
					key.handle,
					id,
					key.version,
					change.icon
				));
		const { revision } = await proven(() =>
			api.updateVault(id, info.revision, body)
		);
		Object.assign(info, { ...change, revision });
	}

	async function deleteVault(id: string) {
		const info = vaults.value.find((v) => v.id === id);
		if (!info) throw new Error('VAULT_NOT_FOUND');
		await proven(() => api.deleteVault(id, info.revision));
		await load();
	}

	/// Deletes a locked private vault with its items, then reloads.
	async function deleteLockedVault(id: string) {
		const info = locked.value.find((v) => v.id === id);
		if (!info) throw new Error('VAULT_NOT_FOUND');
		await proven(() => api.deleteVault(id, info.revision, true));
		await load();
	}

	// The key each grant is wrapped to and the org and team it belongs to
	// (null: the user key, whatever `orgId` or `teamId` the server sends
	// along); no handle while the chain waits. A team key counts only if it
	// opened through the chain of the vault's org.
	const opener = (v: VaultDto) => {
		const orgs = useOrgsStore();
		if (v.via === 'user')
			return {
				handle: vault().unlockedKeys().handle,
				orgId: null,
				teamId: null,
			};
		const team =
			v.via === 'team' && v.teamId
				? useTeamsStore().teamKey(v.teamId)
				: undefined;
		return {
			handle: !v.orgId
				? undefined
				: v.via === 'member'
					? orgs.membershipHandle(v.orgId)
					: v.via === 'org'
						? orgs.orgKeyHandle(v.orgId)
						: team?.orgId === v.orgId
							? team.handle
							: undefined,
			orgId: v.orgId,
			teamId: v.via === 'team' ? v.teamId : null,
		};
	};

	// Whether two handles hold the same key: what one seals the other opens.
	async function sameKey(a: number, b: number, vaultId: string, v: number) {
		const probe = await crypto.sealVaultKeyLink(a, a, vaultId, v, v);
		try {
			release(await crypto.openVaultKeyLink(b, probe, vaultId, v, v));
			return true;
		} catch {
			return false;
		}
	}

	/// Opens the vault key of `v` through the chain its path names. While a
	/// rotation runs, the old version's key comes from `rotating.fromGrant`
	/// (same path) and the new one only from the link sealed under it
	/// (`linked`): a server cannot slip in a key of its own. A new-version
	/// grant that opens to another key refuses the vault
	/// (`ROTATION_KEY_MISMATCH`); without a link that opens, only the old key
	/// comes back (`linked` false), for reading the items not rotated yet. A
	/// rotating vault without `linked` has no write key (`writeKey`).
	/// Undefined while the chain waits. The caller owns the handles.
	async function openVaultKeys(
		v: VaultDto
	): Promise<OpenedVaultKeys | undefined> {
		const via = opener(v);
		const parent = via.handle;
		if (parent === undefined) return undefined;
		const ref = { orgId: via.orgId, teamId: via.teamId };
		const unwrap = (g: { envelope: string; keyVersion: number }) =>
			crypto.unwrapVaultKey(parent, g.envelope, v.id, g.keyVersion);
		const from = v.rotating?.fromGrant;
		const plain = async () => ({
			key: {
				...ref,
				handle: await unwrap(v.grant),
				version: v.grant.keyVersion,
			},
			linked: false,
		});
		if (!from || from.keyVersion === v.keyVersion) return plain();
		let old: number;
		try {
			old = await unwrap(from);
		} catch {
			// Items not rotated yet stay unreadable.
			return plain();
		}
		const link = v.rotating?.link;
		const linked = link
			? await crypto
					.openVaultKeyLink(
						old,
						link,
						v.id,
						from.keyVersion,
						v.keyVersion
					)
					.catch(() => undefined)
			: undefined;
		const granted =
			v.grant.keyVersion === v.keyVersion
				? await unwrap(v.grant).catch(() => undefined)
				: undefined;
		const oldRef = { handle: old, version: from.keyVersion };
		// No link that opens: no legitimate rotation looks like this. Only the
		// old key, for the items not rotated yet; the new-version grant could
		// be a key of the server's and is never used.
		if (linked === undefined) {
			if (granted !== undefined) release(granted);
			return { key: { ...ref, ...oldRef }, linked: false };
		}
		if (granted !== undefined) {
			const same = await sameKey(linked, granted, v.id, v.keyVersion);
			release(granted);
			if (!same) {
				release(linked);
				release(old);
				throw new Error('ROTATION_KEY_MISMATCH');
			}
		}
		return {
			key: { ...ref, handle: linked, version: v.keyVersion },
			old: oldRef,
			linked: true,
		};
	}

	// Another account's vaults through emergency access (and their items)
	// are the emergency store's: never one of the own vaults, lists or counts.
	const ownOnly = (data: api.SyncDto): api.SyncDto => {
		const other = new Set(
			data.vaults.filter((v) => v.via === 'emergency').map((v) => v.id)
		);
		return other.size
			? {
					...data,
					vaults: data.vaults.filter((v) => !other.has(v.id)),
					items: data.items.filter((i) => !other.has(i.vaultId)),
				}
			: data;
	};

	// Tabs of one browser queue here, so only one of them creates the vault.
	// Without Web Locks (old browsers) the server's checks are all there is.
	const withDefaultVaultLock = (action: () => Promise<void>) =>
		typeof navigator !== 'undefined' && navigator.locks
			? navigator.locks.request('wirevault-default-vault', action)
			: action();

	/// A picture that does not open, or is none, is left out.
	async function openIcon(key: number, v: VaultDto) {
		if (!v.icon) return null;
		const icon = await crypto
			.openVaultIcon(key, v.id, v.keyVersion, v.icon)
			.catch(() => '');
		return isImageData(icon) ? icon : null;
	}

	/// A vault's sealed folder tree; none stored is an empty one.
	const openTree = async (
		key: number,
		vaultId: string,
		version: number,
		sealed: string | null | undefined
	): Promise<VaultFoldersJs> =>
		sealed
			? crypto.openVaultFolders(key, vaultId, version, sealed)
			: { folders: [] };

	/// Syncs and opens everything. `afterSync: false` leaves the writes that
	/// follow a sync (key creation, key requests, purging the trash) to
	/// another context: the extension's popup leaves them to its background.
	async function load({ afterSync = true } = {}) {
		const mine = epoch;
		const { handle, publicKey, keyId, dataKeyWrap } =
			vault().unlockedKeys();
		const uid = userId();
		let data = ownOnly(await proven(() => api.sync()));
		// Every user has a private vault. One the sync names counts even if it
		// does not open: a second one must never be made for it.
		const noPrivate = () =>
			!data.vaults.some((v) => v.via === 'user' && !v.data);
		if (noPrivate())
			await withDefaultVaultLock(async () => {
				// Another tab may have created it while this one waited.
				data = ownOnly(await proven(() => api.sync()));
				if (noPrivate())
					data.vaults.push(await createPrivateVault(publicKey));
			});
		// Offline edits waiting: the vault shows them, and the merges that
		// collided before a restart.
		const queue = pendingStore();
		let waiting = (await queue?.getValue()) ?? [];
		// Hosts that keep no conflicts keep them in memory across loads.
		const collided = queue?.conflicts
			? ((await queue.conflicts.getValue()) ?? [])
			: null;
		data = withPending(data, waiting);
		const orgs = useOrgsStore();
		await orgs.openChain(data.orgs);
		// A key from a recovery or a rotation has its data key wrapped to it.
		const key = dataKeyWrap
			? await crypto.unwrapUserDataKey(handle, dataKeyWrap, uid, keyId)
			: await crypto.deriveUserDataKey(handle);
		// An older, sealed account key exists: what only it opens is locked,
		// not broken.
		const sealed = vault().sealed.length > 0;
		// Vaults whose chain waits, or locked ones: neither shown nor unreadable.
		const hidden = new Set<string>();
		const isData = new Set(
			data.vaults.filter((v) => v.data).map((v) => v.id)
		);

		const next = {
			vaults: [] as VaultInfo[],
			dataVaults: [] as VaultInfo[],
			records: new Map<string, DataRecordEntry>(),
			items: new Map<string, DecryptedItem>(),
			unreadable: new Map<string, UnreadableItem>(),
			locked: [] as LockedVault[],
			lockedMetas: new Set<string>(),
			unreadableOrgMetas: new Set<string>(),
			goneRecords: new Set(
				data.items
					.filter((i) => i.purgedAt && isData.has(i.vaultId))
					.map((i) => i.id)
			),
			folders: [] as Folder[],
			metas: new Map<string, Meta>(),
			sortingUnreadable: false,
			orgMetas: new Map<string, OrgMeta>(),
			attachments: new Map<string, Attachment[]>(),
			shared: new Map<string, SharedInfo>(),
			staleItems: new Set(
				data.items
					.filter((i) => i.keyStale && !i.purgedAt)
					.map((i) => i.id)
			),
			vaultKeys: new Map<string, StoredVaultKey>(),
			itemKeys: new Map<string, ItemKeyRef>(),
			metaRevisions: new Map<string, number>(),
			orgMetaRevisions: new Map<string, number>(),
			trees: new Map<
				string,
				{ tree: VaultFoldersJs; revision: number }
			>(),
		};

		// Old version keys of rotating vaults: only for the items below.
		const oldKeys = new Map<string, KeyRef>();
		await Promise.all(
			data.vaults.map(async (v) => {
				try {
					const opened = await openVaultKeys(v);
					if (!opened) {
						hidden.add(v.id);
						return;
					}
					const vk = opened.key.handle;
					next.vaultKeys.set(v.id, {
						...opened.key,
						writable: !v.rotating || opened.linked,
					});
					if (opened.old) oldKeys.set(v.id, opened.old);
					const tree = await openTree(
						vk,
						v.id,
						v.keyVersion,
						v.folders
					).catch(() => undefined);
					if (tree)
						next.trees.set(v.id, {
							tree,
							revision: v.foldersRevision ?? 0,
						});
					(v.data ? next.dataVaults : next.vaults).push({
						id: v.id,
						// A name that does not open must not lock out the items.
						name: await crypto
							.openVaultName(vk, v.id, v.keyVersion, v.name)
							.catch(() => translate('vault.unreadableName')),
						icon: await openIcon(vk, v),
						folders: tree?.folders ?? [],
						foldersUnreadable: !tree,
						role: v.role,
						revision: v.revision,
						keyVersion: v.keyVersion,
						orgId: opened.key.orgId,
						keyStale: v.keyStale,
						exposedAt: v.exposedAt,
						rotating: v.rotating,
						...(data.wirecloud && {
							suspended: opened.key.orgId
								? !!data.orgs.find(
										(o) => o.id === opened.key.orgId
									)?.wirecloud?.suspended
								: data.wirecloud.privateSuspended,
						}),
					});
				} catch {
					next.vaultKeys.delete(v.id);
					if (sealed && v.via === 'user') {
						hidden.add(v.id);
						next.locked.push({
							id: v.id,
							revision: v.revision,
							items: data.items.filter(
								(i) => i.vaultId === v.id && !i.purgedAt
							).length,
							data: v.data,
						});
					}
					// Otherwise its items end up in `unreadable` below.
				}
			})
		);

		// In the order of the sync, whatever each took to open: the first
		// private vault is the default target.
		const order = new Map(data.vaults.map((v, at) => [v.id, at]));
		for (const list of [next.vaults, next.dataVaults])
			list.sort((a, b) => order.get(a.id)! - order.get(b.id)!);

		await Promise.all(
			data.items
				.filter((i) => !i.purgedAt && !hidden.has(i.vaultId))
				.map(async (i) => {
					// An item not rotated yet opens with the old version's key.
					const vk = [
						next.vaultKeys.get(i.vaultId),
						oldKeys.get(i.vaultId),
					].find((k) => k?.version === i.vaultKeyVersion);
					let ik: number | undefined;
					try {
						if (!vk || i.itemKey === null || i.data === null)
							throw new Error('UNREADABLE');
						ik = await crypto.openItemKey(
							vk.handle,
							i.itemKey,
							i.vaultId,
							i.vaultKeyVersion
						);
						const open = isData.has(i.vaultId)
							? crypto.openDataRecord
							: crypto.openItem;
						const opened = await open(
							ik,
							i.data,
							i.id,
							i.itemKeyVersion,
							i.schemaVersion
						);
						next.itemKeys.set(i.id, {
							handle: ik,
							version: i.itemKeyVersion,
							vaultVersion: i.vaultKeyVersion,
						});
						if (isData.has(i.vaultId))
							next.records.set(i.id, {
								id: i.id,
								vaultId: i.vaultId,
								revision: i.revision,
								deletedAt: i.deletedAt,
								record: opened as DataRecordJs,
							});
						else {
							next.items.set(
								i.id,
								toDecrypted(i, opened as ItemJs)
							);
							if (i.attachments?.length)
								next.attachments.set(
									i.id,
									await openAttachments(ik, i)
								);
						}
					} catch {
						if (ik !== undefined) release(ik);
						// A record that does not open is left out.
						if (!isData.has(i.vaultId))
							next.unreadable.set(i.id, {
								vaultId: i.vaultId,
								revision: i.revision,
								deletedAt: i.deletedAt,
							});
					}
				})
		);

		oldKeys.forEach((k) => release(k.handle));

		// Shared with me: each opened through its own grant, from a sender
		// whose public key comes from the key routes, never from the grant.
		const senders = senderKeys(data.orgs);
		await Promise.all(
			(data.shared ?? [])
				.filter(
					(i) =>
						!next.items.has(i.id) &&
						!next.unreadable.has(i.id) &&
						!i.purgedAt &&
						i.data !== null
				)
				.map(async (i) => {
					const opened = await openShared(i, data.orgs, senders);
					if (!opened) return;
					try {
						const item = await crypto.openItem(
							opened.handle,
							i.data!,
							i.id,
							i.itemKeyVersion,
							i.schemaVersion
						);
						next.itemKeys.set(i.id, {
							handle: opened.handle,
							version: i.itemKeyVersion,
						});
						next.items.set(i.id, toDecrypted(i, item));
						next.shared.set(i.id, {
							role: i.role,
							orgId: i.orgId,
							sharedBy: opened.grant.createdBy,
							sharer: opened.sharer,
						});
						if (i.attachments?.length)
							next.attachments.set(
								i.id,
								await openAttachments(opened.handle, i)
							);
					} catch {
						release(opened.handle);
						next.itemKeys.delete(i.id);
						next.items.delete(i.id);
						next.shared.delete(i.id);
					}
				})
		);

		await Promise.all(
			data.folders
				.filter((f) => !f.deletedAt)
				.map(async (f) => {
					try {
						next.folders.push({
							id: f.id,
							parentId: f.parentId,
							name: (await crypto.openUserData(
								key,
								'folder',
								uid,
								f.id,
								f.name
							)) as string,
							revision: f.revision,
						});
					} catch {
						// A folder that does not open is left out.
						next.sortingUnreadable = true;
					}
				})
		);

		await Promise.all(
			data.metas.map(async (m: MetaDto) => {
				next.metaRevisions.set(m.itemId, m.revision);
				try {
					next.metas.set(
						m.itemId,
						parseMeta(
							await crypto.openUserData(
								key,
								'item-meta',
								uid,
								m.itemId,
								m.data
							)
						)
					);
				} catch {
					next.sortingUnreadable = true;
					// Unreadable metadata counts as none; a locked one must
					// not be overwritten before it is restored.
					if (sealed) next.lockedMetas.add(m.itemId);
				}
			})
		);

		await Promise.all(
			data.orgMetas.map(async (m: OrgMetaDto) => {
				next.orgMetaRevisions.set(m.itemId, m.revision);
				const ik = next.itemKeys.get(m.itemId);
				try {
					if (ik?.version !== m.itemKeyVersion)
						throw new Error('UNREADABLE');
					next.orgMetas.set(
						m.itemId,
						parseOrgMeta(
							await crypto.openItemOrgMeta(
								ik.handle,
								m.data,
								m.itemId,
								m.itemKeyVersion
							)
						)
					);
				} catch {
					// Counts as none, but is not overwritten (putOrgMetaNow).
					next.unreadableOrgMetas.add(m.itemId);
				}
			})
		);

		// Waiting edits of items whose keys a rotation elsewhere replaced: while
		// the old keys are still open (the app ran through it) they are sealed
		// again under the new ones; otherwise they can no longer go out.
		const rekey = async (e: PendingEntry): Promise<PendingEntry> => {
			if (
				e.kind === 'update' &&
				e.body &&
				e.itemKeyVersion !== undefined
			) {
				const now = next.itemKeys.get(e.itemId);
				if (!now || now.version === e.itemKeyVersion) return e;
				const old = itemKeys.get(e.itemId);
				if (old?.version !== e.itemKeyVersion)
					return { ...e, error: KEY_ROTATED };
				const { schemaVersion } = e.body;
				const move = (blob: string) =>
					crypto.resealItemBlob(
						old.handle,
						now.handle,
						blob,
						e.itemId,
						old.version,
						now.version,
						schemaVersion
					);
				const data = await move(e.body.data);
				const shown = next.items.get(e.itemId);
				if (shown)
					next.items.set(e.itemId, {
						...shown,
						item: await crypto.openItem(
							now.handle,
							data,
							e.itemId,
							now.version,
							schemaVersion
						),
					});
				return {
					...e,
					itemKeyVersion: now.version,
					body: { data, schemaVersion },
					base: e.base && (await move(e.base)),
					error: undefined,
				};
			}
			if (e.kind === 'create' && e.body && 'itemKey' in e.body) {
				const vk = next.vaultKeys.get(e.vaultId);
				if (!vk || vk.version === e.body.vaultKeyVersion) return e;
				const opened = next.itemKeys.get(e.itemId);
				const ik = opened ?? itemKeys.get(e.itemId);
				if (!ik || !vk.writable) return { ...e, error: KEY_ROTATED };
				const itemKey = await crypto.sealItemKey(
					vk.handle,
					ik.handle,
					e.vaultId,
					vk.version
				);
				// Kept from the last load: this one could not open it.
				if (!opened) {
					itemKeys.delete(e.itemId);
					next.unreadable.delete(e.itemId);
					const shown = items.value.get(e.itemId);
					if (shown) next.items.set(e.itemId, shown);
				}
				next.itemKeys.set(e.itemId, {
					...ik,
					vaultVersion: vk.version,
				});
				return {
					...e,
					body: { ...e.body, itemKey, vaultKeyVersion: vk.version },
					error: undefined,
				};
			}
			return e;
		};
		if (queue && waiting.length) {
			const now = await Promise.all(
				waiting.map((e) =>
					rekey(e).catch(() => ({ ...e, error: KEY_ROTATED }))
				)
			);
			const same = new Set(waiting);
			const changed = new Map(
				now.filter((e) => !same.has(e)).map((e) => [e.id, e])
			);
			if (changed.size && mine === epoch)
				await editQueue(queue, (list) =>
					list.map((e) => changed.get(e.id) ?? e)
				);
			waiting = now;
		}

		if (mine !== epoch) {
			// Locked while loading: free what this run opened and keep nothing.
			for (const k of [
				...next.vaultKeys.values(),
				...next.itemKeys.values(),
			])
				release(k.handle);
			release(key);
			return;
		}
		// A folder tree written while the sync was under way is newer than it.
		for (const v of data.vaults) {
			const local = trees.get(v.id);
			const info = [...next.vaults, ...next.dataVaults].find(
				(x) => x.id === v.id
			);
			if (
				!local ||
				!info ||
				local.revision <= (v.foldersRevision ?? 0) ||
				vaultKeys.get(v.id)?.version !==
					next.vaultKeys.get(v.id)?.version
			)
				continue;
			next.trees.set(v.id, local);
			info.folders = local.tree.folders;
			info.foldersUnreadable = false;
		}
		// A reload replaces the handles of the last load.
		for (const k of [...vaultKeys.values(), ...itemKeys.values()])
			release(k.handle);
		if (dataKey !== undefined) release(dataKey);
		dataKey = key;
		vaultKeys = next.vaultKeys;
		itemKeys = next.itemKeys;
		metaRevisions = next.metaRevisions;
		orgMetaRevisions = next.orgMetaRevisions;
		trees = next.trees;
		vaults.value = next.vaults;
		dataVaults.value = next.dataVaults;
		records.value = next.records;
		items.value = next.items;
		unreadable.value = next.unreadable;
		locked.value = next.locked;
		lockedMetas = next.lockedMetas;
		unreadableOrgMetas = next.unreadableOrgMetas;
		goneRecords = next.goneRecords;
		folders.value = next.folders;
		metas.value = next.metas;
		sortingUnreadable.value = next.sortingUnreadable;
		orgMetas.value = next.orgMetas;
		attachments.value = next.attachments;
		shared.value = next.shared;
		staleItems.value = next.staleItems;
		wirecloud.value = data.wirecloud ?? null;
		// Apps without a better-auth session learn the account's picture here.
		const account = useSessionStore().user;
		if (account && data.image !== undefined) account.image = data.image;
		pending.value = waiting;
		if (collided) conflicts.value = new Map(collided);
		// Start and unlock: what waits goes out.
		if (queue) void flushPending();
		if (!afterSync) return;
		// Key creation and key requests need the vault keys just opened.
		void orgs.afterSync();
		if ([...records.value.values()].some((r) => r.deletedAt))
			void useDataStore().purgeTrashed();
	}

	/// Looks up the public key (base64, with the sender's name and email) a
	/// grant names as its sender: a member's
	/// membership key from the member list of the item's org (`member`, only
	/// for an org item), a person's account key from the people of the own
	/// orgs (`user`, only for an item of a private vault), each by the key id
	/// the grant names. Each list is read once per load.
	function senderKeys(orgs: OrgDto[]) {
		const memberLists = new Map<string, Promise<MemberDto[]>>();
		let people: Promise<PersonDto[]> | undefined;
		return async (g: ItemGrantEnvelopeDto, orgId: string | null) => {
			let sender: MemberDto | PersonDto | undefined;
			if (g.senderType === 'member' && orgId) {
				if (!orgs.some((o) => o.id === orgId)) return;
				let list = memberLists.get(orgId);
				if (!list) {
					list = proven(() => orgApi.listMembers(orgId));
					memberLists.set(orgId, list);
				}
				sender = (await list.catch(() => [])).find(
					(m) => m.userId === g.createdBy
				);
			} else if (g.senderType === 'user' && !orgId) {
				people ??= proven(() => api.people());
				sender = (await people.catch(() => [])).find(
					(p) => p.userId === g.createdBy
				);
			}
			return sender?.key?.keyId === g.senderKeyId
				? {
						name: sender.name,
						email: sender.email,
						publicKey: sender.key.publicKey,
					}
				: undefined;
		};
	}

	/// The item key of a shared item: the first of its grants (of the item's
	/// key version) that opens with the own key it names (account key,
	/// membership key of the item's org, a team key opened through that org)
	/// and the sender's public key (`senderKeys`). A grant someone else
	/// wrapped does not open.
	async function openShared(
		i: SharedItemDto,
		orgs: OrgDto[],
		senders: ReturnType<typeof senderKeys>
	) {
		const own = vault().unlockedKeys();
		for (const g of i.grants) {
			if (g.keyVersion !== i.itemKeyVersion) continue;
			let recipient: number | undefined;
			if (g.granteeType === 'user') {
				if (
					!i.orgId &&
					g.granteeId === userId() &&
					g.granteeKeyId === own.keyId
				)
					recipient = own.handle;
			} else if (g.granteeType === 'member') {
				const membership = orgs.find(
					(o) => o.id === i.orgId
				)?.membership;
				if (
					i.orgId &&
					membership?.memberId === g.granteeId &&
					membership.key?.keyId === g.granteeKeyId
				)
					recipient = useOrgsStore().membershipHandle(i.orgId);
			} else {
				const ref = useTeamsStore().teamKey(g.granteeId);
				if (
					ref &&
					ref.orgId === i.orgId &&
					ref.keyId === g.granteeKeyId
				)
					recipient = ref.handle;
			}
			if (recipient === undefined) continue;
			const sharer = await senders(g, i.orgId);
			if (!sharer) continue;
			try {
				const handle = await crypto.unwrapItemGrant(
					recipient,
					g.envelope,
					fromB64(sharer.publicKey),
					i.id,
					g.keyVersion
				);
				return { handle, grant: g, sharer };
			} catch {
				// Another grant may open.
			}
		}
		return undefined;
	}

	function toDecrypted(
		i: Pick<
			ItemDto,
			| 'id'
			| 'vaultId'
			| 'revision'
			| 'deletedAt'
			| 'updatedAt'
			| 'editedAt'
		>,
		item: ItemJs
	): DecryptedItem {
		return {
			id: i.id,
			vaultId: i.vaultId,
			revision: i.revision,
			item,
			deletedAt: i.deletedAt,
			updatedAt: i.updatedAt,
			editedAt: i.editedAt,
		};
	}

	const current = (id: string) => {
		const found = items.value.get(id);
		if (!found) throw new Error('ITEM_NOT_FOUND');
		return found;
	};

	/// A new, unsaved item (revision 0) from the template of `type`: a
	/// built-in one, or `t:<id>`, a template readable for vault `vaultId`.
	async function create(type: string, vaultId?: string) {
		const target = vaultId ?? vaults.value[0]?.id;
		if (!target) throw new Error('VAULT_NOT_FOUND');
		const template = useDataStore().templateFor(type, target);
		return {
			id: uuidv7(),
			vaultId: target,
			revision: 0,
			item: template
				? await crypto.newItemFromTemplate(
						type.slice(2),
						// A plain copy the worker can receive.
						JSON.parse(JSON.stringify(template)) as typeof template
					)
				: await crypto.newItem(type),
			deletedAt: null,
			updatedAt: new Date().toISOString(),
		} satisfies DecryptedItem;
	}

	// A new item or record under a new item key; `seal` seals its data.
	// `offline`: an item, which may wait in the queue (offline edits).
	async function createSealed(
		vaultId: string,
		id: string,
		seal: (itemKey: number) => Promise<string>,
		offline = false
	) {
		const mine = epoch;
		const vk = writeKey(vaultId);
		const ik = await crypto.newSymmetricKey();
		try {
			const body = {
				id,
				itemKey: await crypto.sealItemKey(
					vk.handle,
					ik,
					vaultId,
					vk.version
				),
				itemKeyVersion: FIRST_VERSION,
				vaultKeyVersion: vk.version,
				schemaVersion: SCHEMA_VERSION,
				data: await seal(ik),
			};
			const send = () => proven(() => api.createItem(vaultId, body));
			await (offline
				? sendOr(
						async () => ({
							kind: 'create',
							itemId: id,
							vaultId,
							body,
							// The merge's base should the create need to go as an edit.
							base: body.data,
						}),
						send
					)
				: send());
		} catch (error) {
			release(ik);
			throw error;
		}
		if (mine === epoch)
			itemKeys.set(id, {
				handle: ik,
				version: FIRST_VERSION,
				vaultVersion: vk.version,
			});
		else release(ik);
	}

	async function insert(draft: DecryptedItem, item: ItemJs) {
		const mine = epoch;
		await createSealed(
			draft.vaultId,
			draft.id,
			(ik) => crypto.sealItem(ik, draft.id, FIRST_VERSION, item),
			true
		);
		return store({ ...draft, item, revision: 1 }, mine);
	}

	/// The item key to write item `id` at `revision` with. A rotation runs
	/// and the item is still on the old vault key: it is rotated first, the
	/// server takes a save only under the new one (`revision` follows).
	async function currentKey(vaultId: string, id: string, revision: number) {
		const mine = epoch;
		let key = itemKeys.get(id);
		if (!key) throw new Error('ITEM_UNREADABLE');
		const keyVersion = [...vaults.value, ...dataVaults.value].find(
			(v) => v.id === vaultId
		)?.keyVersion;
		if (
			keyVersion !== undefined &&
			key.vaultVersion !== undefined &&
			key.vaultVersion < keyVersion
		) {
			const moved = await useRotationStore().rotateItem(vaultId, id);
			if (mine !== epoch) {
				release(moved.handle);
				throw new Error('LOCKED');
			}
			release(key.handle);
			key = {
				handle: moved.handle,
				version: moved.version,
				vaultVersion: keyVersion,
			};
			itemKeys.set(id, key);
			if (moved.from === revision) revision = moved.revision;
		}
		return { key, revision };
	}

	// Locked since `mine` was read: the result goes back to the caller only.
	function store(saved: DecryptedItem, mine: number) {
		const now = new Date().toISOString();
		const result = { ...saved, updatedAt: now, editedAt: now };
		if (mine === epoch) items.value.set(result.id, result);
		return result;
	}

	/// Saves a draft or an edit. `base` is the item as the edit started from:
	/// if the server has a newer one, the two are merged field by field and the
	/// merge is saved. A second 409 in a row is thrown. Without `merge`, the
	/// newer one replaces the stored item and the 409 is thrown (the caller
	/// asks again).
	async function save(
		draft: DecryptedItem,
		base: ItemJs,
		merge = true
	): Promise<SavedItem> {
		const mineEpoch = epoch;
		// Shared with me: the item key came from the grant, no vault key.
		const viaGrant = shared.value.has(draft.id);
		// An item key opened through an unverified vault key may be known to
		// the server: no save into such a vault.
		if (!viaGrant) writeKey(draft.vaultId);
		const item = clean(draft.item);
		if (draft.revision === 0) return insert(draft, item);
		const { key, revision } = await currentKey(
			draft.vaultId,
			draft.id,
			draft.revision
		);
		const seal = (mine: ItemJs) =>
			crypto.sealItem(key.handle, draft.id, key.version, mine);
		const put = async (mine: ItemJs, revision: number) => {
			const data = await seal(mine);
			const result = await proven(() =>
				api.updateItem(draft.id, revision, {
					data,
					schemaVersion: SCHEMA_VERSION,
				})
			);
			return store(
				{ ...draft, item: mine, revision: result.revision },
				mineEpoch
			);
		};
		try {
			// A shared item is edited online only: the offline queue keeps
			// edits of the own vaults.
			if (viaGrant) return await put(item, revision);
			const sent = await sendOr(
				async () => ({
					kind: 'update',
					itemId: draft.id,
					vaultId: draft.vaultId,
					revision,
					itemKeyVersion: key.version,
					body: {
						data: await seal(item),
						schemaVersion: SCHEMA_VERSION,
					},
					base: await seal(clean(base)),
				}),
				() => put(item, revision)
			);
			// Waiting: shown at once; the revision stays until it goes out.
			return sent === QUEUED
				? store({ ...draft, item }, mineEpoch)
				: sent;
		} catch (error) {
			const theirsDto = (error as ApiError).body as {
				current?: ItemDto;
			} | null;
			const server = theirsDto?.current;
			if (errorCode(error) !== 'S-CF' || !server?.data) throw error;
			const theirs = toDecrypted(
				server,
				await crypto.openItem(
					key.handle,
					server.data,
					draft.id,
					server.itemKeyVersion,
					server.schemaVersion
				)
			);
			if (!merge) {
				if (mineEpoch === epoch) items.value.set(theirs.id, theirs);
				throw error;
			}
			const merged = await crypto.mergeItems(
				clean(base),
				item,
				theirs.item
			);
			const saved = await put(merged.item, server.revision);
			return merged.conflicts.length
				? { ...saved, conflicts: merged.conflicts }
				: saved;
		}
	}

	async function move(
		id: string,
		kind: 'trash' | 'restore',
		deletedAt: string | null
	) {
		const mine = epoch;
		const broken = unreadable.value.get(id);
		const item = broken ? undefined : current(id);
		const { revision: at, vaultId } = broken ?? item!;
		const call = kind === 'trash' ? api.trashItem : api.restoreItem;
		const sent = await sendOr(
			async () => ({ kind, itemId: id, vaultId, revision: at }),
			() => proven(() => call(id, at))
		);
		if (mine !== epoch) return;
		// Made offline and deleted offline: nothing goes out, it is gone.
		if (sent === QUEUED && !pending.value.some((e) => e.itemId === id))
			return forget(id);
		const revision = sent === QUEUED ? at : sent.revision;
		if (broken)
			unreadable.value.set(id, { ...broken, revision, deletedAt });
		else items.value.set(id, { ...item!, revision, deletedAt });
	}

	const trash = (id: string) => move(id, 'trash', new Date().toISOString());
	const restore = (id: string) => move(id, 'restore', null);

	/// Moves item `id` of an own vault to vault `vaultId`: its item key is
	/// sealed for that vault's write key, nothing else is sealed again (the
	/// server checks both rights, docs/CLIENT.md "Moving an item"). A change
	/// of the item meanwhile (409 S-CF): the newer version is stored, then the
	/// move goes once more at its revision, as long as the item key is the
	/// same. It lands in folder `folderId` of that vault, else at the top
	/// level; `MOVE_PLACE_FAILED`: it moved, but the place was not stored.
	/// The same call again then only places it.
	const moveToVault = (
		id: string,
		vaultId: string,
		folderId: string | null = null
	) => queued(() => moveNow(id, vaultId, folderId));

	async function moveNow(
		id: string,
		vaultId: string,
		folderId: string | null
	) {
		const mine = epoch;
		const entry = current(id);
		if (shared.value.has(id)) throw new Error('ITEM_NOT_FOUND');
		const orgOf = (v: string) =>
			vaults.value.find((x) => x.id === v)?.orgId;
		const sameOwner = orgOf(entry.vaultId) === orgOf(vaultId);
		// Its place comes along and could not be changed after the move.
		if (folderId && sameOwner && unreadableOrgMetas.has(id))
			throw new Error('ORG_META_UNREADABLE');
		const place = async () => {
			// A folder asked for is always written: the known place may be old.
			if (!folderId && !orgMetas.value.get(id)?.folderId) return;
			await rekeyed(() => putOrgMetaNow(id, () => ({ folderId }))).catch(
				(cause: unknown) => {
					// The old folder is unknown here: that is the top level.
					if (!folderId && !placeOf(id)) return;
					throw new Error('MOVE_PLACE_FAILED', { cause });
				}
			);
		};
		if (entry.vaultId === vaultId) return place();
		const key = itemKeys.get(id);
		if (!key) throw new Error('ITEM_UNREADABLE');
		const vk = writeKey(vaultId);
		const body = {
			vaultId,
			itemKey: await crypto.sealItemKey(
				vk.handle,
				key.handle,
				vaultId,
				vk.version
			),
			itemKeyVersion: key.version,
			vaultKeyVersion: vk.version,
		};
		const send = (revision: number) =>
			proven(() => api.moveItem(id, revision, body));
		let result;
		try {
			result = await send(entry.revision);
		} catch (error) {
			const now = ((error as ApiError).body as { current?: ItemDto })
				?.current;
			if (
				errorCode(error) !== 'S-CF' ||
				!now?.data ||
				now.itemKeyVersion !== key.version
			)
				throw error;
			// The newer version replaces the stored one first, as in `save`:
			// no old content may carry the new revision.
			const theirs = toDecrypted(
				now,
				await crypto.openItem(
					key.handle,
					now.data,
					id,
					now.itemKeyVersion,
					now.schemaVersion
				)
			);
			if (mine === epoch) items.value.set(id, theirs);
			result = await send(now.revision);
		}
		if (mine !== epoch) return;
		items.value.set(id, {
			...(items.value.get(id) ?? entry),
			vaultId,
			revision: result.revision,
		});
		itemKeys.set(id, { ...key, vaultVersion: vk.version });
		// The server dropped the old org's collections and the place.
		if (!sameOwner) {
			orgMetas.value.delete(id);
			orgMetaRevisions.delete(id);
			unreadableOrgMetas.delete(id);
		}
		await place();
	}

	/// For the data store only: seals `record` as item `id` of data vault
	/// `vaultId`, new when `revision` is 0, else with If-Match `revision` (a
	/// 409 S-CF goes to the caller). The worker checks the record first.
	async function putRecord(
		vaultId: string,
		id: string,
		revision: number,
		record: DataRecordJs
	) {
		const mine = epoch;
		writeKey(vaultId);
		const plain = clean(record);
		let saved = FIRST_VERSION;
		if (!revision)
			await createSealed(vaultId, id, (ik) =>
				crypto.sealDataRecord(ik, id, FIRST_VERSION, plain)
			);
		else {
			const at = await currentKey(vaultId, id, revision);
			const data = await crypto.sealDataRecord(
				at.key.handle,
				id,
				at.key.version,
				plain
			);
			saved = (
				await proven(() =>
					api.updateItem(id, at.revision, {
						data,
						schemaVersion: SCHEMA_VERSION,
					})
				)
			).revision;
		}
		const entry = {
			id,
			vaultId,
			revision: saved,
			deletedAt: null,
			record: plain,
		};
		if (mine === epoch) records.value.set(id, entry);
		return entry;
	}

	/// For the data store only: deletes record `id` for good. The server
	/// purges only from the trash, so a live one goes there first. One already
	/// purged elsewhere counts as done.
	async function purgeRecord(id: string) {
		const mine = epoch;
		let entry = records.value.get(id);
		if (!entry) throw new Error('ITEM_NOT_FOUND');
		try {
			if (!entry.deletedAt) {
				const { revision } = await proven(() =>
					api.trashItem(id, entry!.revision)
				);
				entry = {
					...entry,
					revision,
					deletedAt: new Date().toISOString(),
				};
				if (mine === epoch) records.value.set(id, entry);
			}
			const { revision } = entry;
			await proven(() => api.purgeItem(id, revision));
		} catch (error) {
			if (errorCode(error) !== 'IT-NF') throw error;
		}
		if (mine !== epoch) return;
		records.value.delete(id);
		goneRecords.add(id);
		const key = itemKeys.get(id);
		if (key) release(key.handle);
		itemKeys.delete(id);
	}

	async function purge(id: string) {
		const { revision, vaultId } = unreadable.value.get(id) ?? current(id);
		await sendOr(
			async () => ({ kind: 'purge', itemId: id, vaultId, revision }),
			() => proven(() => api.purgeItem(id, revision))
		);
		forget(id);
	}

	function forget(id: string) {
		unreadable.value.delete(id);
		const key = itemKeys.get(id);
		if (key) release(key.handle);
		itemKeys.delete(id);
		items.value.delete(id);
		metas.value.delete(id);
		metaRevisions.delete(id);
		orgMetas.value.delete(id);
		orgMetaRevisions.delete(id);
		attachments.value.delete(id);
	}

	/// Purges every trashed item, readable or not. One failure does not stop
	/// the rest; the caller gets how many of how many were not deleted.
	async function emptyTrash() {
		// Vaults with `read`, or suspended by WireCloud, are left alone: the
		// server would refuse.
		const ids = [...items.value.values()]
			.filter((i) => i.deletedAt && canWrite(vaults.value, i.vaultId))
			.map((i) => i.id);
		// Unreadable ones too, with the same vault rule (read: refused, 409 WC-SUS).
		for (const [id, u] of unreadable.value)
			if (u.deletedAt && canWrite(vaults.value, u.vaultId)) ids.push(id);
		let failed = 0;
		for (const id of ids)
			try {
				await purge(id);
			} catch {
				failed++;
			}
		return { total: ids.length, failed };
	}

	/// Older versions, newest first; versions that do not open are left out.
	async function history(id: string) {
		const mine = epoch;
		const key = itemKeys.get(id);
		if (!key) throw new Error('ITEM_UNREADABLE');
		const list = await proven(() => api.itemHistory(id));
		// Locked meanwhile: the handle is gone, nothing is decrypted.
		if (mine !== epoch) throw new Error('LOCKED');
		const opened = await Promise.all(
			list.map(async (h) => {
				try {
					return {
						revision: h.revision,
						createdAt: h.createdAt,
						item: await crypto.openItem(
							key.handle,
							h.data,
							id,
							h.itemKeyVersion,
							h.schemaVersion
						),
					};
				} catch {
					return null;
				}
			})
		);
		return opened.filter((h) => h !== null);
	}

	async function restoreVersion(id: string, revision: number) {
		const now = current(id);
		const old = (await history(id)).find((h) => h.revision === revision);
		if (!old) throw new Error('VERSION_NOT_FOUND');
		return save({ ...now, item: old.item }, now.item);
	}

	// Every write drops the ids known to be dead here: a trashed or purged
	// record, or one that is no collection of the data vault of `orgId`
	// (null: the own one). An id not loaded here stays: it may be newer than
	// this load.
	const known = (list: string[], orgId: string | null) =>
		list.filter((c) => {
			const r = records.value.get(c);
			if (goneRecords.has(c)) return false;
			return (
				!r ||
				(!r.deletedAt &&
					r.record.kind === 'collection' &&
					dataVaults.value.find((v) => v.id === r.vaultId)?.orgId ===
						orgId)
			);
		});

	/// Whether record `id` was deleted for good: the id can never be used again.
	const isGone = (id: string) => goneRecords.has(id);

	// `patch` as a function: computed from the stored state, also after a 409.
	type MetaPatch = Partial<Meta> | ((base: Meta) => Partial<Meta>);

	async function putMetaNow(id: string, patch: MetaPatch) {
		if (dataKey === undefined) throw new Error('NOT_LOADED');
		if (lockedMetas.has(id)) throw new Error('META_LOCKED');
		const mine = epoch;
		const key = dataKey;
		const uid = userId();
		const put = async (base: Meta, revision: number) => {
			// A plain copy: the stored base is reactive and cannot go to the worker.
			const next = clean({
				...base,
				...(typeof patch === 'function' ? patch(base) : patch),
			});
			next.collections = known(next.collections, null);
			if (
				next.tags.length > MAX_TAGS ||
				next.tags.some((t) => t.length > MAX_TAG_CHARS)
			)
				throw new Error('META_TOO_LARGE');
			const data = await crypto.sealUserData(
				key,
				'item-meta',
				uid,
				id,
				next
			);
			if (data.length > MAX_SEALED_META)
				throw new Error('META_TOO_LARGE');
			const result = await proven(() =>
				api.putMeta(id, data, revision || undefined)
			);
			if (mine !== epoch) return;
			metas.value.set(id, next);
			metaRevisions.set(id, result.revision);
		};
		const base = metas.value.get(id) ?? NO_META;
		const revision = metaRevisions.get(id) ?? 0;
		try {
			await put(base, revision);
		} catch (error) {
			if (errorCode(error) !== 'S-CF') throw error;
			// Changed elsewhere: apply the patch on top of the stored state.
			const stored = (error as ApiError).body as {
				current: MetaDto | null;
			} | null;
			const row = stored?.current;
			await put(
				row
					? parseMeta(
							await crypto.openUserData(
								key,
								'item-meta',
								uid,
								id,
								row.data
							)
						)
					: NO_META,
				row?.revision ?? 0
			);
		}
	}

	/// The org meta of item `id`, changed by `change` from the stored one,
	/// sealed under the item key (the server checks the write right).
	/// `merge` false: one changed elsewhere meanwhile stays (409 S-CF).
	async function putOrgMetaNow(
		id: string,
		change: (base: OrgMeta) => Partial<OrgMeta>,
		merge = true
	) {
		const { vaultId } = current(id);
		const orgId = vaults.value.find((v) => v.id === vaultId)?.orgId ?? null;
		// It does not open here: never overwrite it.
		if (unreadableOrgMetas.has(id)) throw new Error('ORG_META_UNREADABLE');
		// As `save`: nothing under an item key a forged vault key opened.
		writeKey(vaultId);
		const key = itemKeys.get(id);
		if (!key) throw new Error('ITEM_UNREADABLE');
		const mine = epoch;
		const put = async (base: OrgMeta, revision: number) => {
			const next = clean({ ...base, ...change(base) });
			next.collections = known(next.collections, orgId);
			const data = await crypto.sealItemOrgMeta(
				key.handle,
				id,
				key.version,
				next
			);
			if (data.length > MAX_SEALED_META)
				throw new Error('META_TOO_LARGE');
			const result = await proven(() =>
				api.putOrgMeta(
					id,
					{ data, itemKeyVersion: key.version },
					revision || undefined
				)
			);
			if (mine !== epoch) return;
			orgMetas.value.set(id, next);
			orgMetaRevisions.set(id, result.revision);
		};
		try {
			await put(
				orgMetas.value.get(id) ?? NO_ORG_META,
				orgMetaRevisions.get(id) ?? 0
			);
		} catch (error) {
			if (!merge || errorCode(error) !== 'S-CF') throw error;
			// Changed elsewhere: apply the change on top of the stored state.
			const row = (
				(error as ApiError).body as {
					current: OrgMetaDto | null;
				} | null
			)?.current;
			await put(
				row
					? parseOrgMeta(
							await crypto.openItemOrgMeta(
								key.handle,
								row.data,
								id,
								row.itemKeyVersion
							)
						)
					: NO_ORG_META,
				row?.revision ?? 0
			);
		}
	}

	// One change at a time: two quick changes (folder, then favorite) would
	// otherwise start from the same base and the later answer would win.
	let metaQueue: Promise<unknown> = Promise.resolve();
	function queued(action: () => Promise<void>) {
		const run = metaQueue.then(action);
		metaQueue = run.catch(() => {});
		return run;
	}
	const putMeta = (id: string, patch: MetaPatch) =>
		queued(() => putMetaNow(id, patch));

	/// The key moved on (a rotation, 409 RO-VER): reload, then once more.
	const rekeyed = (action: () => Promise<void>) =>
		action().catch(async (error: unknown) => {
			if (errorCode(error) !== 'RO-VER') throw error;
			await load();
			return action();
		});

	// Org metas and folder trees: in order, and only with the server.
	const organize = (action: () => Promise<void>) =>
		queued(() => rekeyed(action)).catch(onlineOnly);

	/// Puts item `id` into folder `folderId` of its vault (null: the top
	/// level). Not for an item shared with me: its place is its vault's.
	async function placeItem(id: string, folderId: string | null) {
		if (shared.value.has(id)) throw new Error('ITEM_NOT_FOUND');
		return organize(() => putOrgMetaNow(id, () => ({ folderId })));
	}

	/// For `lib/convertFolders`: as `placeItem`, but an item that has a place
	/// by now, or whose org meta or key changed since the last load, stays as
	/// it is (409 S-CF, RO-VER).
	const placeUnplaced = (id: string, folderId: string) =>
		queued(async () => {
			if (!placeOf(id))
				await putOrgMetaNow(id, () => ({ folderId }), false);
		}).catch(onlineOnly);

	const folderIds = computed(
		() =>
			new Map(
				vaults.value.map((v) => [
					v.id,
					new Set(v.folders.map((f) => f.id)),
				])
			)
	);

	/// The folder item `id` lies in; null at the top level, for a folder
	/// that is gone and for an item shared with me.
	function placeOf(id: string) {
		const folderId = orgMetas.value.get(id)?.folderId;
		const vaultId = items.value.get(id)?.vaultId;
		return folderId &&
			vaultId &&
			!shared.value.has(id) &&
			folderIds.value.get(vaultId)?.has(folderId)
			? folderId
			: null;
	}

	async function changeFoldersNow(vaultId: string, change: FolderChange) {
		const mine = epoch;
		const key = writeKey(vaultId);
		const stored = trees.get(vaultId);
		if (!stored) throw new Error('FOLDERS_UNREADABLE');
		const put = async (base: VaultFoldersJs, revision: number) => {
			const tree = changeTree(base, change);
			const data = await crypto.sealVaultFolders(
				key.handle,
				vaultId,
				key.version,
				tree
			);
			const result = await proven(() =>
				api.putFolders(vaultId, revision, {
					data,
					keyVersion: key.version,
				})
			);
			// Locked, or a load meanwhile brought a newer tree.
			if (
				mine !== epoch ||
				(trees.get(vaultId)?.revision ?? 0) > result.revision
			)
				return;
			trees.set(vaultId, { tree, revision: result.revision });
			const info = vaults.value.find((v) => v.id === vaultId);
			if (info) info.folders = tree.folders;
		};
		try {
			await put(stored.tree, stored.revision);
		} catch (error) {
			const now = (
				(error as ApiError).body as {
					current?: { data: string | null; revision: number };
				} | null
			)?.current;
			if (errorCode(error) !== 'S-CF' || !now) throw error;
			// Changed elsewhere: apply the change on top of the stored tree.
			const theirs = await openTree(
				key.handle,
				vaultId,
				key.version,
				now.data
			).catch((error: unknown) => {
				if (!TREE_UNREADABLE.includes((error as Error)?.message))
					throw error;
				throw new Error('FOLDERS_UNREADABLE', { cause: error });
			});
			await put(theirs, now.revision);
		}
	}

	/// Changes the folder tree of a vault (write right). `change` gets plain
	/// copies and returns the new list; it runs again on the stored tree when
	/// that changed meanwhile, so it must work from what it is given. A tree
	/// that does not open is never overwritten (`FOLDERS_UNREADABLE`).
	const changeFolders = (vaultId: string, change: FolderChange) =>
		organize(() => changeFoldersNow(vaultId, change));

	/// Puts item `id` into collection `collectionId` (`on`) or takes it out:
	/// an own collection in the own meta, an org's in the item's org meta
	/// (only for an item of that org's vaults).
	async function setCollection(
		id: string,
		collectionId: string,
		on: boolean
	) {
		const record = records.value.get(collectionId);
		const orgId = dataVaults.value.find(
			(v) => v.id === record?.vaultId
		)?.orgId;
		if (record?.record.kind !== 'collection' || orgId === undefined)
			throw new Error('ITEM_NOT_FOUND');
		const change = (list: string[]) =>
			on
				? [...new Set([...list, collectionId])]
				: list.filter((c) => c !== collectionId);
		if (!orgId)
			return putMeta(id, (m) => ({ collections: change(m.collections) }));
		const vaultId = current(id).vaultId;
		if (vaults.value.find((v) => v.id === vaultId)?.orgId !== orgId)
			throw new Error('IOM-ORG');
		return organize(() =>
			putOrgMetaNow(id, (m) => ({ collections: change(m.collections) }))
		);
	}

	function sealFolder(id: string, name: string) {
		if (name.length > MAX_FOLDER_NAME)
			throw new Error('FOLDER_NAME_TOO_LONG');
		if (dataKey === undefined) throw new Error('NOT_LOADED');
		return crypto.sealUserData(dataKey, 'folder', userId(), id, name);
	}

	async function createFolder(name: string, parentId: string | null = null) {
		const mine = epoch;
		const id = uuidv7();
		const sealed = await sealFolder(id, name);
		await proven(() => api.createFolder({ id, parentId, name: sealed }));
		const folder = { id, parentId, name, revision: 1 };
		if (mine === epoch) folders.value.push(folder);
		return folder;
	}

	async function updateFolder(
		id: string,
		parentId: string | null,
		name: string
	) {
		const folder = folders.value.find((f) => f.id === id);
		if (!folder) throw new Error('FOLDER_NOT_FOUND');
		const sealed = await sealFolder(id, name);
		const { revision } = await proven(() =>
			api.updateFolder(id, folder.revision, { parentId, name: sealed })
		);
		Object.assign(folder, { parentId, name, revision });
	}

	const renameFolder = (id: string, name: string) =>
		updateFolder(
			id,
			folders.value.find((f) => f.id === id)?.parentId ?? null,
			name
		);
	const moveFolder = (id: string, parentId: string | null) =>
		updateFolder(
			id,
			parentId,
			folders.value.find((f) => f.id === id)?.name ?? ''
		);

	async function deleteFolder(id: string) {
		const folder = folders.value.find((f) => f.id === id);
		if (!folder) throw new Error('FOLDER_NOT_FOUND');
		await proven(() => api.deleteFolder(id, folder.revision));
		// The server removes the subfolders with it.
		const gone = subtree(id, folders.value);
		folders.value = folders.value.filter((f) => !gone.has(f.id));
	}

	/// The user data key (folders, item metas, the owner's Send data), once
	/// the vault is loaded.
	function userDataKey() {
		if (dataKey === undefined) throw new Error('NOT_LOADED');
		return dataKey;
	}

	/// For the orgs and sends stores: the open key of a vault, if it may be passed
	/// on (see `writeKey`).
	const vaultKey = (id: string) => {
		const key = vaultKeys.get(id);
		return key?.writable ? key : undefined;
	};

	/// Says from now on whether it is still the same unlock: false after a
	/// lock, whoever unlocks next.
	function unlockCheck() {
		const mine = epoch;
		return () => mine === epoch;
	}

	/// For `lib/transfer` only: the key handles of the loaded vaults and items.
	/// `alive` turns false when the vault is locked.
	function transferContext() {
		return {
			// Imports seal new items: only vaults with a write key.
			vaultKeys: new Map([...vaultKeys].filter(([, k]) => k.writable)),
			itemKeys,
			dataKey,
			userId: userId(),
			alive: unlockCheck(),
		};
	}

	// ---- Item grants (docs/CLIENT.md, Item grants).

	/// Shares item `itemId` of a vault the user manages with `target`: its
	/// item key, wrapped from the own key (the membership key of the vault's
	/// org, else the account key) to the target's current key as the key
	/// routes list it (the org's member list and teams, the people of the own
	/// orgs). The server checks who may receive it.
	async function shareItem(
		itemId: string,
		target: ShareTarget,
		role: 'read' | 'write'
	) {
		const { vaultId } = current(itemId);
		const v = vaults.value.find((x) => x.id === vaultId);
		const key = itemKeys.get(itemId);
		if (!v || v.role !== 'manage' || !key)
			throw new Error('ITEM_NOT_FOUND');
		const orgs = useOrgsStore();
		let to: { keyId: number; publicKey: string } | null | undefined;
		let sender: number | undefined;
		let senderKeyId: number | undefined;
		if (v.orgId) {
			const orgId = v.orgId;
			const org = orgs.orgs.find((o) => o.id === orgId);
			sender = orgs.membershipHandle(orgId);
			senderKeyId = org?.membership.key?.keyId;
			if (target.granteeType === 'member')
				to = (await proven(() => orgApi.listMembers(orgId))).find(
					(m) => m.memberId === target.granteeId && !m.service
				)?.key;
			else if (target.granteeType === 'team') {
				const team = org?.teams.find(
					(t) => t.id === target.granteeId
				)?.key;
				to = team && !team.stale ? team : undefined;
			}
		} else if (target.granteeType === 'user') {
			const own = vault().unlockedKeys();
			sender = own.handle;
			senderKeyId = own.keyId;
			to = (await proven(() => api.people())).find(
				(p) => p.userId === target.granteeId
			)?.key;
		}
		if (!to || sender === undefined || senderKeyId === undefined)
			throw new Error('SHARE_RECIPIENT');
		const envelope = await crypto.wrapItemGrant(
			key.handle,
			sender,
			fromB64(to.publicKey),
			itemId,
			key.version
		);
		return proven(() =>
			api.createItemGrant(itemId, {
				...target,
				granteeKeyId: to.keyId,
				role,
				keyVersion: key.version,
				senderKeyId,
				envelope,
			})
		);
	}

	/// Revokes a grant: the grantee loses the item at once; the reload runs
	/// the rotation engine, which gives the item a new key.
	async function revokeItemGrant(itemId: string, grantId: string) {
		await proven(() => api.revokeItemGrant(itemId, grantId));
		// Revoked: a failed sync is its own error, not a failed revoke.
		await load().catch((cause: unknown) => {
			throw new Error('REVOKE_SYNC_FAILED', { cause });
		});
	}

	// ---- Attachments (docs/CLIENT.md, Attachments).

	const ATTACHMENT_RETRIES = 3;
	const retryPause = (attempt: number) =>
		new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));

	/// Seals `file` under a new file key and uploads it to item `itemId` as
	/// `name`. Refused before anything is sealed when it is larger than the
	/// server's limit (`ATTACHMENT_TOO_LARGE`, with `limit`). A lost answer
	/// or connection is tried again with the same id (the server answers
	/// the same upload with 200). During a rotation the item moves to the
	/// new key first (`409 RO-VER`: sync, rotate it, seal the metadata
	/// again, retry once).
	async function uploadAttachment(
		itemId: string,
		file: Blob,
		name: string,
		progress?: UploadProgress
	) {
		name = safeFileName(name);
		const mine = epoch;
		const alive = () => {
			if (mine !== epoch) throw new Error('LOCKED');
		};
		const { vaultId } = current(itemId);
		if (!shared.value.has(itemId)) writeKey(vaultId);
		const offline = (error: unknown) => {
			throw unreachable(error) ? new Error('ATTACHMENT_OFFLINE') : error;
		};
		const limit = await attachmentApi.attachmentLimit().catch(offline);
		if (limit !== undefined && file.size > limit)
			throw Object.assign(new Error('ATTACHMENT_TOO_LARGE'), { limit });
		const id = uuidv7();
		const fileKey = await crypto.newSymmetricKey();
		try {
			const body = await attachmentApi.sealStream(
				crypto,
				fileKey,
				id,
				file.stream(),
				file.size,
				(share) => progress?.('sealing', share)
			);
			if (body.size !== attachmentApi.sealedSize(file.size))
				throw new Error('FILE_CHANGED');
			alive();
			const mime = file.type || 'application/octet-stream';
			const sealMeta = async () => {
				const at = current(itemId);
				const { key, revision } = await currentKey(
					vaultId,
					itemId,
					at.revision
				);
				// Rotated first: the item has a new revision.
				if (revision !== at.revision && mine === epoch)
					items.value.set(itemId, { ...at, revision });
				return {
					version: key.version,
					meta: await crypto.sealAttachmentMeta(
						key.handle,
						fileKey,
						itemId,
						id,
						name,
						file.size,
						mime
					),
				};
			};
			let sealed = await sealMeta();
			progress?.('sending');
			let rotated = false;
			let dto: attachmentApi.AttachmentDto;
			for (let attempt = 0; ; attempt++) {
				alive();
				try {
					dto = await proven(() =>
						attachmentApi.putAttachment(
							itemId,
							id,
							body,
							sealed.meta,
							sealed.version
						)
					);
					break;
				} catch (error) {
					if (errorCode(error) === 'RO-VER' && !rotated) {
						rotated = true;
						await load();
						alive();
						sealed = await sealMeta();
						continue;
					}
					if (unreachable(error) && attempt < ATTACHMENT_RETRIES) {
						await retryPause(attempt);
						continue;
					}
					offline(error);
				}
			}
			const added: Attachment = {
				id,
				createdAt: dto.createdAt,
				name,
				size: file.size,
				mime,
				sealed: {
					size: dto.size,
					meta: dto.meta,
					itemKeyVersion: dto.itemKeyVersion,
				},
			};
			if (mine === epoch)
				attachments.value.set(itemId, [
					...(attachments.value.get(itemId) ?? []),
					added,
				]);
			return added;
		} finally {
			release(fileKey);
		}
	}

	/// The plaintext of an attachment, whole and verified (`finish` of the
	/// block reader) before it is returned: a cut or changed stream fails
	/// (`DECRYPT_FAILED`). The server not reachable: `ATTACHMENT_OFFLINE`.
	/// `progress` gets the share read (0 to 1).
	async function downloadAttachment(
		itemId: string,
		attachmentId: string,
		progress?: (share: number) => void
	): Promise<{ name: string; mime: string; data: Blob }> {
		const found = attachments.value
			.get(itemId)
			?.find((a) => a.id === attachmentId);
		const key = itemKeys.get(itemId);
		if (!found || !key) throw new Error('ITEM_NOT_FOUND');
		if (found.sealed.itemKeyVersion !== key.version)
			throw new Error('ITEM_UNREADABLE');
		const meta = await crypto.openAttachmentMeta(
			key.handle,
			found.sealed.meta,
			itemId,
			attachmentId
		);
		try {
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
			release(meta.fileKeyHandle);
		}
	}

	async function deleteAttachment(itemId: string, attachmentId: string) {
		const mine = epoch;
		if (!shared.value.has(itemId)) writeKey(current(itemId).vaultId);
		await proven(() =>
			attachmentApi.deleteAttachment(itemId, attachmentId)
		).catch((error: unknown) => {
			// Gone already: what the user wanted.
			if (errorCode(error) !== 'AT-NF') throw error;
		});
		if (mine !== epoch) return;
		const left = (attachments.value.get(itemId) ?? []).filter(
			(a) => a.id !== attachmentId
		);
		if (left.length) attachments.value.set(itemId, left);
		else attachments.value.delete(itemId);
	}

	// ---- Offline edits (desktop, `lib/pendingQueue.ts`).

	const QUEUED = Symbol('queued');
	// An entry sealed under an item key a rotation replaced, with the old key
	// no longer open.
	const KEY_ROTATED = 'KEY_ROTATED';
	// The entry being sent: a new write leaves it as it is.
	let sending: string | undefined;

	// The queue changes one at a time: the flush and new writes both read,
	// change and write it.
	let editing: Promise<unknown> = Promise.resolve();
	function editQueue(
		queue: PendingStore,
		edit: (list: PendingEntry[]) => PendingEntry[]
	) {
		const mine = epoch;
		const run = editing.then(async () => {
			const list = (await queue.getValue()) ?? [];
			const next = edit(list);
			if (next !== list) await queue.setValue(next);
			if (mine === epoch) pending.value = next;
		});
		editing = run.catch(() => {});
		return run;
	}

	// Refused offline as the server refuses it online: a vault with the role
	// `read` (403 A-NATR), or one WireCloud suspended (409 WC-SUS).
	function refuse(vaultId: string) {
		const v = vaults.value.find((x) => x.id === vaultId);
		if (v?.suspended)
			throw new ApiError('WC-SUS', 409, {
				code: 'WC-SUS',
				details: { scope: v.orgId ? 'org' : 'private' },
			});
		if (!canWrite(vaults.value, vaultId))
			throw new ApiError('A-NATR', 403, { code: 'A-NATR' });
	}

	/// Sends an item write. With offline edits on it waits in the queue
	/// instead while entries wait (they go first) or when the server is
	/// unreachable.
	async function sendOr<T>(
		entry: () => Promise<Omit<PendingEntry, 'id'>>,
		send: () => Promise<T>
	): Promise<T | typeof QUEUED> {
		const queue = pendingStore();
		if (!queue) return send();
		const waits = !!(await queue.getValue())?.length;
		if (!waits)
			try {
				return await send();
			} catch (error) {
				if (!unreachable(error)) throw error;
			}
		const next = await entry();
		refuse(next.vaultId);
		await editQueue(queue, (list) =>
			// Tried and unanswered: the server may have taken it.
			queueUp(
				list,
				{ ...next, id: uuidv7(), ...(!waits && { tried: true }) },
				sending
			)
		);
		if (waits) void flushPending();
		return QUEUED;
	}

	let flushing: Promise<void> | null = null;
	let again = false;

	/// Sends the waiting entries in order, one flush at a time (a call while
	/// one runs makes it go once more). It stops while the server is
	/// unreachable, on a 401 (the queue stays for the same account) and when
	/// the vault locks. An entry refused otherwise keeps its error, and the
	/// item's later entries wait behind it; the others go on.
	function flushPending(): Promise<void> {
		if (flushing) {
			again = true;
			return flushing;
		}
		flushing = (async () => {
			try {
				do {
					again = false;
					await flushNow();
				} while (again);
			} finally {
				// In the same step as the last check: a call after it starts anew.
				flushing = null;
			}
		})();
		return flushing;
	}

	async function flushNow() {
		const mine = epoch;
		// Bound once: another account's session never sends this queue (it
		// connects only after a lock, which ends this run).
		const queue = pendingStore();
		if (!queue || dataKey === undefined) return;
		const held = new Set<string>();
		for (;;) {
			// Picked under the queue's lock, so a new edit leaves this entry as
			// it is from here on; marked as tried before it goes.
			const pick: { next?: PendingEntry } = {};
			await editQueue(queue, (list) => {
				for (const e of list) {
					if (held.has(e.itemId)) continue;
					// Sealed under a key that is gone: it can never go out, so it
					// holds nothing back either.
					if (e.error !== KEY_ROTATED) {
						pick.next = e;
						break;
					}
				}
				sending = pick.next?.id;
				const next = pick.next;
				return next && !next.tried
					? list.map((e) => (e === next ? { ...e, tried: true } : e))
					: list;
			});
			const next = pick.next;
			if (!next || mine !== epoch) {
				sending = undefined;
				return;
			}
			try {
				const sent = await sendEntry(next, mine);
				await editQueue(queue, (list) =>
					list
						.filter((e) => e.id !== next.id)
						.map((e) =>
							// After a merge, a later edit must merge with it too.
							e.itemId === next.itemId &&
							sent.revision !== undefined &&
							!(sent.merged && e.kind === 'update')
								? { ...e, revision: sent.revision }
								: e
						)
				);
			} catch (error) {
				if (
					unreachable(error) ||
					(error as ApiError).status === 401 ||
					mine !== epoch
				)
					return;
				held.add(next.itemId);
				const status = (error as ApiError).status;
				const retryable =
					status === 408 ||
					status === 429 ||
					status >= 500 ||
					errorCode(error) === 'S-CF';
				await editQueue(queue, (list) =>
					list.map((e) =>
						e.id === next.id
							? {
									...e,
									error: errorCode(error) ?? 'FAILED',
									retryable: retryable || undefined,
								}
							: e
					)
				);
			} finally {
				sending = undefined;
			}
		}
	}

	// One entry to the server: the item's new revision (none after a purge).
	async function sendEntry(
		e: PendingEntry,
		mine: number
	): Promise<{ revision?: number; merged?: boolean }> {
		const at = e.revision!;
		if (e.kind === 'update') return putWaiting(e, mine);
		let revision: number;
		try {
			if (e.kind === 'purge') {
				await proven(() => api.purgeItem(e.itemId, at));
				return {};
			}
			if (e.kind === 'create') {
				const body = e.body as ItemFields & { id: string };
				try {
					({ revision } = await proven(() =>
						api.createItem(e.vaultId, body)
					));
				} catch (error) {
					if (errorCode(error) !== 'IT-EX') throw error;
					// Taken before, its answer lost: the content goes again as an
					// edit of the first revision.
					return await putWaiting(
						{
							...e,
							kind: 'update',
							revision: FIRST_VERSION,
							body: {
								data: body.data,
								schemaVersion: body.schemaVersion,
							},
						},
						mine
					);
				}
			} else
				({ revision } = await proven(() =>
					(e.kind === 'trash' ? api.trashItem : api.restoreItem)(
						e.itemId,
						at
					)
				));
		} catch (error) {
			// Not on the server (a create that never arrived, or purged
			// elsewhere): nothing left to do.
			if (e.kind !== 'create' && (error as ApiError).status === 404)
				return {};
			throw error;
		}
		const item = items.value.get(e.itemId);
		const broken = unreadable.value.get(e.itemId);
		if (mine === epoch && item)
			items.value.set(e.itemId, { ...item, revision });
		if (mine === epoch && broken)
			unreadable.value.set(e.itemId, { ...broken, revision });
		return { revision };
	}

	// A waiting edit. On a 409 it is merged with the server's version and
	// saved once more, as `save` does online; a second 409 is thrown.
	async function putWaiting(e: PendingEntry, mine: number) {
		const body = e.body as { data: string; schemaVersion: number };
		const put = (revision: number, data: typeof body) =>
			proven(() => api.updateItem(e.itemId, revision, data));
		let merged: { item: ItemJs; conflicts: string[] } | undefined;
		let revision: number;
		try {
			({ revision } = await put(e.revision!, body));
		} catch (error) {
			const server = (
				(error as ApiError).body as {
					current?: ItemDto;
				} | null
			)?.current;
			const key = itemKeys.get(e.itemId);
			if (errorCode(error) !== 'S-CF' || !server?.data || !key || !e.base)
				throw error;
			const open = (data: string, version: number, schema: number) =>
				crypto.openItem(key.handle, data, e.itemId, version, schema);
			merged = await crypto.mergeItems(
				await open(e.base, key.version, body.schemaVersion),
				await open(body.data, key.version, body.schemaVersion),
				await open(
					server.data,
					server.itemKeyVersion,
					server.schemaVersion
				)
			);
			({ revision } = await put(server.revision, {
				data: await crypto.sealItem(
					key.handle,
					e.itemId,
					key.version,
					merged.item
				),
				schemaVersion: SCHEMA_VERSION,
			}));
		}
		const item = items.value.get(e.itemId);
		if (mine === epoch && item) {
			items.value.set(e.itemId, {
				...item,
				revision,
				...(merged && { item: merged.item }),
			});
			if (merged?.conflicts.length) {
				conflicts.value.set(e.itemId, merged.conflicts);
				await keepConflicts();
			}
		}
		return { revision, merged: !!merged };
	}

	// The conflicts as shown, beside the queue of the connected account
	// (plain arrays: IndexedDB cannot clone the reactive ones).
	const keepConflicts = () =>
		pendingStore()
			?.conflicts?.setValue(
				[...conflicts.value].map(([id, fields]) => [id, [...fields]])
			)
			.catch(() => {});

	/// The user saw the merge of `itemId`: its note goes, here and stored.
	async function dismissConflict(itemId: string) {
		conflicts.value.delete(itemId);
		await keepConflicts();
	}

	/// Drops a waiting entry the server keeps refusing; the vault loads again
	/// to show what the server has.
	async function discardPending(id: string) {
		const queue = pendingStore();
		if (!queue) return;
		await editQueue(queue, (list) => list.filter((e) => e.id !== id));
		await load();
	}

	return {
		vaults,
		dataVaults,
		wirecloud,
		records,
		items,
		unreadable,
		locked,
		folders,
		metas,
		sortingUnreadable,
		orgMetas,
		attachments,
		shared,
		staleItems,
		shareItem,
		revokeItemGrant,
		uploadAttachment,
		downloadAttachment,
		deleteAttachment,
		load,
		create,
		save,
		trash,
		restore,
		moveToVault,
		purge,
		emptyTrash,
		history,
		restoreVersion,
		setMeta: putMeta,
		setCollection,
		changeFolders,
		placeItem,
		placeUnplaced,
		placeOf,
		isGone,
		createFolder,
		renameFolder,
		moveFolder,
		deleteFolder,
		clear,
		unlockCheck,
		transferContext,
		userDataKey,
		vaultKey,
		openVaultKeys,
		createVault,
		createDataVault,
		putRecord,
		purgeRecord,
		updateVault,
		deleteVault,
		deleteLockedVault,
		grant,
		grantTeam,
		clearExposure,
		pending,
		conflicts,
		dismissConflict,
		flushPending,
		discardPending,
	};
});
