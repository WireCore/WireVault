import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode, type ApiError } from '../lib/errors';
import * as orgApi from '../lib/orgApi';
import type { MemberDto } from '../lib/orgApi';
import * as rotationApi from '../lib/rotationApi';
import type {
	ItemRecipient,
	PendingItem,
	RotationItem,
} from '../lib/rotationApi';
import * as api from '../lib/vaultApi';
import { fromB64, toB64, type PersonDto } from '../lib/vaultApi';
import { useItemsStore, type OpenedVaultKeys, type VaultInfo } from './items';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useTeamsStore } from './teams';
import { useVaultStore } from './vault';

/// What rotates right now: `done` of `total` items of a vault; an org,
/// membership or team key counts as one (`id`: the org for membership).
export type RotationProgress = {
	kind: 'org' | 'membership' | 'team' | 'vault' | 'item';
	id: string;
	done: number;
	total: number;
};

// The server takes 4 MiB per batch: the entries as sent (JSON) stay below
// this, the rest is room for the body around them. One item is at most
// 3.5 MiB, so each fits alone.
const BATCH_BYTES = 3.75 * 1024 * 1024;
// Between two batches: the page stays usable and the server's limit is spared.
const BATCH_PAUSE_MS = 250;
// After a 429 without a Retry-After.
const RATE_LIMIT_MS = 60_000;
// Without a batch for this long, another manager may take over.
const TAKEOVER_MS = 10 * 60_000;
// Not now: another client rotates, or an org or team key must go first.
const WAIT = ['RO-RUN', 'RO-ORD'];
// A membership rotation against a sync that was behind (an envelope came or
// went, another device rotated, the policy changed): reload, try once more.
const RELOAD = ['K-SET', 'M-VER', 'RO-VER', 'RC-OFF'];
// Vault grants per request of a membership rotation (the server takes
// 5000, about 600 bytes each); more go ahead in pages.
const MEMBERSHIP_PAGE = 2000;

type Recipient = {
	granteeType: string;
	granteeId: string;
	keyId: number;
	publicKey: string;
};

const pause = () =>
	new Promise((resolve) => setTimeout(resolve, BATCH_PAUSE_MS));
// The wait a 429 (RL) asks for, or undefined for any other error.
function backoffOf(error: unknown) {
	if (
		errorCode(error) !== 'RL' &&
		(error as ApiError | undefined)?.status !== 429
	)
		return;
	const seconds = (error as ApiError).retryAfter;
	return seconds ? seconds * 1000 : RATE_LIMIT_MS;
}
// The item of a batch refused because its attachments (409 RO-ATT) or its
// item grants (409 RO-SET) changed since the page was read, if that is the
// error.
const staleAttachments = (error: unknown) =>
	['RO-ATT', 'RO-SET'].includes(errorCode(error) ?? '')
		? (error as ApiError).body &&
			((error as ApiError).body as { itemId?: string }).itemId
		: undefined;
// What the core says when sealed data itself does not open.
const UNREADABLE = ['DECRYPT_FAILED', 'INVALID_ENVELOPE'];
// The same for a folder tree: one outside the format opens for nobody, and a
// writer must not hold up a rotation with it.
const UNREADABLE_TREE = [...UNREADABLE, 'ITEM_INVALID', 'ITEM_TOO_LARGE'];
// An item that cannot move: the UI offers to purge it, in its own vault.
const itemError = (itemId: string, vaultId: string) =>
	Object.assign(new Error('ROTATION_ITEM'), { itemId, vaultId });

export const useRotationStore = defineStore('rotation', () => {
	const progress = ref<RotationProgress | null>(null);
	// The first failure per subject (`vault:<id>`, `team:<id>`, `org:<id>`,
	// `membership:<orgId>`); a subject that succeeds later drops it.
	const errors = ref(new Map<string, unknown>());
	const lastError = computed<unknown>(
		() => errors.value.values().next().value ?? null
	);
	const running = ref(false);
	// Orgs whose membership rotation got one reload in this run (`RELOAD`).
	let retried = new Set<string>();
	// A sync during a pass: one more pass after it.
	let again = false;
	// Raised by `clear` (lock): a pass stops at its next step.
	let epoch = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let retryAt = 0;
	// After a 429: no pass before this time (`later` reloads then).
	let quietUntil = 0;
	// Each org's members list and the people of the own orgs, once per pass.
	let memberLists = new Map<string, Promise<MemberDto[]>>();
	let people: Promise<PersonDto[]> | undefined;
	const membersOf = (orgId: string) => {
		let found = memberLists.get(orgId);
		if (!found) {
			found = proven(() => orgApi.listMembers(orgId));
			memberLists.set(orgId, found);
		}
		return found;
	};

	const proven = <T>(action: () => Promise<T>) =>
		useVaultStore().withProof(action);
	const release = (handle: number) =>
		void crypto.releaseKey(handle).catch(() => {});
	const alive = (mine: number) => {
		if (mine !== epoch) throw new Error('LOCKED');
	};
	const releaseKeys = (keys: OpenedVaultKeys | undefined) => {
		if (keys) release(keys.key.handle);
		if (keys?.old) release(keys.old.handle);
	};

	/// The public key each recipient's wrap goes to, only as this client
	/// knows it: a member's from the members list (the own one as opened
	/// here; with `fresh` never a stale one, a departed org key holder could
	/// open it), a team's and the org's from the sync (the org key, if opened
	/// here, must be that one too). Anything else refuses the whole set,
	/// before anything is wrapped.
	async function targets<R extends Recipient>(
		orgId: string,
		recipients: R[],
		types: string[],
		{ managersOnly = false, fresh = false } = {}
	) {
		const orgs = useOrgsStore();
		const org = orgs.orgs.find((o) => o.id === orgId);
		const own = orgs.membershipHandle(orgId);
		const opened = orgs.openedOrgKey(orgId);
		let members: MemberDto[] | undefined;
		const seen = new Set<string>();
		const result: { r: R; to: Uint8Array }[] = [];
		for (const r of recipients) {
			const id = `${r.granteeType}:${r.granteeId}`;
			let to: string | undefined;
			if (r.granteeType === 'member') {
				members ??= await membersOf(orgId);
				const m = members.find((x) => x.memberId === r.granteeId);
				const listed =
					m?.key &&
					m.key.keyId === r.keyId &&
					m.key.publicKey === r.publicKey &&
					!(fresh && m.key.stale) &&
					(!managersOnly || m.role !== 'member');
				if (listed && r.granteeId === org?.membership.memberId)
					to =
						own !== undefined &&
						toB64(await crypto.publicKeyOf(own)) === r.publicKey
							? r.publicKey
							: undefined;
				else if (listed) to = r.publicKey;
			} else if (r.granteeType === 'team') {
				const key = org?.teams.find((t) => t.id === r.granteeId)?.key;
				if (
					key &&
					!key.stale &&
					key.keyId === r.keyId &&
					key.publicKey === r.publicKey
				)
					to = r.publicKey;
			} else if (r.granteeType === 'org' && r.granteeId === orgId) {
				const key = org?.orgKey;
				if (
					key &&
					!key.stale &&
					key.keyId === r.keyId &&
					key.publicKey === r.publicKey &&
					(!opened ||
						(opened.keyId === key.keyId &&
							opened.publicKey === key.publicKey))
				)
					to = r.publicKey;
			}
			if (
				!org ||
				!types.includes(r.granteeType) ||
				to === undefined ||
				seen.has(id)
			)
				throw new Error('ROTATION_RECIPIENTS');
			seen.add(id);
			result.push({ r, to: fromB64(to) });
		}
		return result;
	}

	/// A private vault's only recipient: the own account key as opened here.
	function ownTarget<R extends Recipient>(recipients: R[]) {
		const { publicKey, keyId } = useVaultStore().unlockedKeys();
		const [r] = recipients;
		if (
			recipients.length !== 1 ||
			r.granteeType !== 'user' ||
			r.granteeId !== useSessionStore().user!.id ||
			r.keyId !== keyId ||
			r.publicKey !== toB64(publicKey)
		)
			throw new Error('ROTATION_RECIPIENTS');
		return [{ r, to: publicKey }];
	}

	/// Who the item grants of an item (of a vault of `orgId`, null: private)
	/// go to, each checked as `targets` does (an org item: members and teams
	/// of the org) or against the people of the own orgs (a private item:
	/// account keys), and the own key they are wrapped from: the membership
	/// key in the org, else the account key.
	async function grantTargets(
		orgId: string | null,
		recipients: ItemRecipient[]
	) {
		if (orgId) {
			const orgs = useOrgsStore();
			const sender = orgs.membershipHandle(orgId);
			const senderKeyId = orgs.orgs.find((o) => o.id === orgId)
				?.membership.key?.keyId;
			if (sender === undefined || senderKeyId === undefined)
				throw new Error('ROTATION_KEY_MISSING');
			const checked = await targets(orgId, recipients, [
				'member',
				'team',
			]);
			return { checked, sender, senderKeyId };
		}
		people ??= proven(() => api.people());
		const list = await people;
		const seen = new Set<string>();
		const checked = recipients.map((r) => {
			const key = list.find((p) => p.userId === r.granteeId)?.key;
			if (
				r.granteeType !== 'user' ||
				key?.keyId !== r.keyId ||
				key.publicKey !== r.publicKey ||
				seen.has(r.granteeId)
			)
				throw new Error('ROTATION_RECIPIENTS');
			seen.add(r.granteeId);
			return { r, to: fromB64(r.publicKey) };
		});
		const own = useVaultStore().unlockedKeys();
		return { checked, sender: own.handle, senderKeyId: own.keyId };
	}

	/// The listed vault keys, each opened here through this org's chain in
	/// its version (never a private vault), wrapped to `to`.
	async function rewrapVaults(
		orgId: string,
		list: { id: string; keyVersion: number }[],
		to: Uint8Array,
		mine: number
	) {
		if (!list.length) return [];
		// Only the vaults: the items of the sync are not needed here.
		const { vaults } = await proven(() => api.sync());
		const result = [];
		for (const { id, keyVersion } of list) {
			alive(mine);
			const v = vaults.find((x) => x.id === id);
			const keys = v && (await useItemsStore().openVaultKeys(v));
			try {
				// While the vault rotates its new key counts only from the link.
				const unverified =
					v?.rotating && !keys?.linked && keyVersion === v.keyVersion;
				const ref =
					keys?.key.orgId === orgId && !unverified
						? [keys.key, keys.old].find(
								(k) => k?.version === keyVersion
							)
						: undefined;
				if (!ref) throw new Error('ROTATION_KEY_MISSING');
				result.push({
					vaultId: id,
					keyVersion,
					envelope: await crypto.wrapVaultKey(
						ref.handle,
						to,
						id,
						keyVersion
					),
				});
			} finally {
				releaseKeys(keys);
			}
		}
		return result;
	}

	/// A 409 RO-VER on a key rotation: if the key moved on meanwhile, someone
	/// else did it (the reload shows it); otherwise it is a real refusal.
	async function movedOn(error: unknown, check: () => Promise<boolean>) {
		if (errorCode(error) !== 'RO-VER' || !(await check())) throw error;
		return true;
	}

	/// Step 2: a new org key, wrapped to the org managers whose membership key
	/// is not stale (the others get it by request once they rotated), with
	/// the team keys
	/// opened here moved along. For a stale key this client holds, also the
	/// vault keys; for an orphaned one (no holder left) the server turns the
	/// vault org grants into requests.
	async function rekeyOrg(orgId: string, mine: number) {
		const orgs = useOrgsStore();
		const opened = orgs.openedOrgKey(orgId);
		const info = await proven(() => rotationApi.getRekey(orgId));
		alive(mine);
		const stale = info.stale && opened?.keyId === info.fromKeyId;
		if (!(stale || info.orphaned) || info.toKeyId !== info.fromKeyId + 1)
			return false;
		progress.value = { kind: 'org', id: orgId, done: 0, total: 1 };
		const recipients = await targets(
			orgId,
			info.recipients.map((r) => ({
				granteeType: 'member',
				granteeId: r.memberId,
				keyId: r.keyId,
				publicKey: r.publicKey,
			})),
			['member'],
			{ managersOnly: true, fresh: true }
		);
		const pair = await crypto.newKeyPair();
		try {
			const grants = await Promise.all(
				recipients.map(async ({ r, to }) => ({
					memberId: r.granteeId,
					keyId: r.keyId,
					envelope: await crypto.wrapOrgKey(
						pair.handle,
						to,
						orgId,
						info.toKeyId,
						r.granteeId
					),
				}))
			);
			// Team keys opened here through this org move to the new org key.
			const teamOrgGrants: { teamId: string; envelope: string }[] = [];
			for (const t of info.teams) {
				const ref = useTeamsStore().teamKey(t.teamId);
				if (
					ref?.orgId !== orgId ||
					ref.keyId !== t.keyId ||
					ref.publicKey !== t.publicKey
				)
					continue;
				teamOrgGrants.push({
					teamId: t.teamId,
					envelope: await crypto.wrapTeamKey(
						ref.handle,
						pair.publicKey,
						t.teamId,
						t.keyId,
						'org',
						orgId
					),
				});
			}
			// Orphaned: nobody can open the vault keys through the org key.
			const vaultOrgGrants = info.orphaned
				? []
				: await rewrapVaults(orgId, info.vaults, pair.publicKey, mine);
			// Every automation account key moves to the new org key: only a
			// holder of the old one gets here (an orphaned rekey lists none).
			const serviceAccountWraps: {
				accountId: string;
				envelope: string;
			}[] = [];
			for (const a of info.serviceAccounts) {
				if (a.orgKeyId !== opened?.keyId)
					throw new Error('ROTATION_KEY_MISSING');
				const account = await crypto.unwrapServiceAccountKey(
					opened.handle,
					a.envelope,
					orgId,
					a.orgKeyId
				);
				try {
					serviceAccountWraps.push({
						accountId: a.accountId,
						envelope: await crypto.wrapServiceAccountKey(
							account,
							pair.publicKey,
							orgId,
							info.toKeyId
						),
					});
				} finally {
					release(account);
				}
			}
			alive(mine);
			await proven(() =>
				rotationApi.rekey(orgId, {
					keyId: info.toKeyId,
					publicKey: toB64(pair.publicKey),
					grants,
					teamOrgGrants,
					vaultOrgGrants,
					serviceAccountWraps,
				})
			).catch((error: unknown) =>
				movedOn(error, async () => {
					const now = await proven(() => rotationApi.getRekey(orgId));
					return now.fromKeyId !== info.fromKeyId;
				})
			);
		} finally {
			release(pair.handle);
		}
		return true;
	}

	/// Step 1: a new own membership key for a stale one (a manager who could
	/// open its recovery wrap left). Every envelope wrapped to the old key is
	/// opened here with it and wrapped to the new pair; the private half goes
	/// to the own account key and, with recovery on, a recovery wrap to the
	/// org key of the sync; none while that is stale (its departed holder
	/// could open it): `createRecoveryWraps` adds it after the rekey.
	async function rotateMembership(orgId: string, mine: number) {
		const orgs = useOrgsStore();
		const org = orgs.orgs.find((o) => o.id === orgId);
		const key = org?.membership.key;
		const own = orgs.membershipHandle(orgId);
		if (
			!org ||
			!key?.stale ||
			own === undefined ||
			toB64(await crypto.publicKeyOf(own)) !== key.publicKey
		)
			return false;
		const memberId = org.membership.memberId;
		const orgKey = org.orgKey;
		const opened = orgs.openedOrgKey(orgId);
		const wrapRecovery = org.policy.recoveryEnabled && !orgKey?.stale;
		if (
			wrapRecovery &&
			(!orgKey ||
				(opened &&
					(opened.keyId !== orgKey.keyId ||
						opened.publicKey !== orgKey.publicKey)))
		)
			throw new Error('ROTATION_RECIPIENTS');
		const envelopes = await proven(() => orgApi.membershipEnvelopes(orgId));
		alive(mine);
		progress.value = { kind: 'membership', id: orgId, done: 0, total: 1 };
		const uid = useSessionStore().user!.id;
		const account = useVaultStore().unlockedKeys().publicKey;
		const keyId = key.keyId + 1;
		const pair = await crypto.newKeyPair();
		// Opened with the old key, wrapped to the new pair, freed.
		const move = async (
			open: () => Promise<number>,
			wrap: (handle: number) => Promise<string>
		) => {
			alive(mine);
			const handle = await open();
			try {
				return await wrap(handle);
			} finally {
				release(handle);
			}
		};
		try {
			const vaultGrants: orgApi.VaultWrap[] = [];
			for (const g of envelopes.vaultGrants)
				vaultGrants.push({
					vaultId: g.vaultId,
					keyVersion: g.keyVersion,
					envelope: await move(
						() =>
							crypto.unwrapVaultKey(
								own,
								g.envelope,
								g.vaultId,
								g.keyVersion
							),
						(h) =>
							crypto.wrapVaultKey(
								h,
								pair.publicKey,
								g.vaultId,
								g.keyVersion
							)
					),
				});
			const teamKeyGrants: orgApi.TeamWrap[] = [];
			for (const g of envelopes.teamKeyGrants)
				teamKeyGrants.push({
					teamId: g.teamId,
					keyId: g.keyId,
					envelope: await move(
						() =>
							crypto.unwrapTeamKey(
								own,
								g.envelope,
								g.teamId,
								g.keyId,
								'member',
								memberId
							),
						(h) =>
							crypto.wrapTeamKey(
								h,
								pair.publicKey,
								g.teamId,
								g.keyId,
								'member',
								memberId
							)
					),
				});
			const orgKeyGrants: orgApi.OrgWrap[] = [];
			for (const g of envelopes.orgKeyGrants)
				orgKeyGrants.push({
					keyId: g.keyId,
					envelope: await move(
						() =>
							crypto.unwrapOrgKey(
								own,
								g.envelope,
								orgId,
								g.keyId,
								memberId
							),
						(h) =>
							crypto.wrapOrgKey(
								h,
								pair.publicKey,
								orgId,
								g.keyId,
								memberId
							)
					),
				});
			const recovery =
				wrapRecovery && orgKey
					? {
							orgKeyId: orgKey.keyId,
							envelope: await crypto.wrapMembershipRecovery(
								pair.handle,
								fromB64(orgKey.publicKey),
								orgId,
								orgKey.keyId,
								memberId,
								keyId
							),
						}
					: null;
			const privateWrap = await crypto.wrapMembershipKey(
				pair.handle,
				account,
				uid,
				orgId,
				keyId
			);
			const publicKey = toB64(pair.publicKey);
			while (vaultGrants.length > MEMBERSHIP_PAGE) {
				const page = vaultGrants.splice(0, MEMBERSHIP_PAGE);
				alive(mine);
				await proven(() =>
					orgApi.stageMembershipVaultGrants(orgId, {
						keyId,
						publicKey,
						vaultGrants: page,
					})
				);
			}
			alive(mine);
			await proven(() =>
				orgApi.rotateMembershipKey(orgId, {
					keyId,
					publicKey,
					privateWrap,
					recovery,
					vaultGrants,
					teamKeyGrants,
					orgKeyGrants,
				})
			);
		} catch (error) {
			if (!RELOAD.includes(errorCode(error) ?? '') || retried.has(orgId))
				throw error;
			retried.add(orgId);
		} finally {
			release(pair.handle);
		}
		return true;
	}

	/// Step 3: a new team key for a stale one this client opened, wrapped to
	/// the team members whose membership key is not stale (the others get it
	/// by request once they rotated) and the org key under D36, with the
	/// team's vault grants moved to it.
	async function rotateTeam(teamId: string, orgId: string, mine: number) {
		const info = await proven(() => rotationApi.getTeamRotation(teamId));
		alive(mine);
		const ref = useTeamsStore().teamKey(teamId);
		if (
			ref?.orgId !== orgId ||
			info.fromKeyId !== ref.keyId ||
			info.toKeyId !== ref.keyId + 1
		)
			return false;
		progress.value = { kind: 'team', id: teamId, done: 0, total: 1 };
		const recipients = await targets(
			orgId,
			info.recipients,
			['member', 'org'],
			{ fresh: true }
		);
		// The client re-creates the team key: the vault grants go to its own
		// new pair.
		const pair = await crypto.newKeyPair();
		try {
			const grants = await Promise.all(
				recipients.map(async ({ r, to }) => ({
					granteeType: r.granteeType,
					granteeId: r.granteeId,
					keyId: r.keyId,
					envelope: await crypto.wrapTeamKey(
						pair.handle,
						to,
						teamId,
						info.toKeyId,
						r.granteeType,
						r.granteeId
					),
				}))
			);
			const vaultGrants = await rewrapVaults(
				orgId,
				info.vaults,
				pair.publicKey,
				mine
			);
			alive(mine);
			await proven(() =>
				rotationApi.rotateTeam(teamId, {
					fromKeyId: info.fromKeyId,
					toKeyId: info.toKeyId,
					publicKey: toB64(pair.publicKey),
					grants,
					vaultGrants,
				})
			).catch((error: unknown) =>
				movedOn(error, async () => {
					const now = await proven(() =>
						rotationApi.getTeamRotation(teamId)
					);
					return now.fromKeyId !== info.fromKeyId;
				})
			);
		} finally {
			release(pair.handle);
		}
		return true;
	}

	/// One item on the new keys: a new item key sealed under the new vault
	/// key, its data and every history entry re-encrypted in the worker. Only
	/// with a new vault key this client created or read from the link. The
	/// caller owns `handle`, the new item key.
	async function reseal(
		vaultId: string,
		keys: OpenedVaultKeys,
		item: PendingItem
	) {
		const old =
			keys.old?.version === item.vaultKeyVersion ? keys.old : null;
		if (!keys.linked) throw new Error('ROTATION_KEY_MISSING');
		// The history is on the item's key; a different one cannot be moved.
		if (
			!old ||
			item.history.some((h) => h.itemKeyVersion !== item.itemKeyVersion)
		)
			throw itemError(item.id, vaultId);
		const from = await crypto
			.openItemKey(
				old.handle,
				item.itemKey,
				vaultId,
				item.vaultKeyVersion
			)
			.catch(() => {
				throw itemError(item.id, vaultId);
			});
		let to: number | undefined;
		try {
			to = await crypto.newSymmetricKey();
			const version = item.itemKeyVersion + 1;
			const blob = (data: string, oldVersion: number, schema: number) =>
				crypto
					.resealItemBlob(
						from,
						to!,
						data,
						item.id,
						oldVersion,
						version,
						schema
					)
					.catch(() => {
						throw itemError(item.id, vaultId);
					});
			const entry: RotationItem = {
				id: item.id,
				revision: item.revision,
				vaultKeyVersion: keys.key.version,
				itemKey: await crypto.sealItemKey(
					keys.key.handle,
					to,
					vaultId,
					keys.key.version
				),
				itemKeyVersion: version,
				data: await blob(
					item.data,
					item.itemKeyVersion,
					item.schemaVersion
				),
				history: [],
			};
			for (const h of item.history)
				entry.history.push({
					revision: h.revision,
					data: await blob(h.data, h.itemKeyVersion, h.schemaVersion),
					itemKeyVersion: version,
				});
			// A stored org meta moves along, re-encrypted in the worker too.
			// One that does not open is unreadable anyway: it goes, so it
			// does not hold up the rotation. Any other failure (a freed
			// handle, the worker) fails the item: the meta may be fine.
			if (item.orgMeta) {
				const { revision } = item.orgMeta;
				const data = await crypto
					.resealItemOrgMeta(
						from,
						to,
						item.orgMeta.data,
						item.id,
						item.orgMeta.itemKeyVersion,
						version
					)
					.catch((error: unknown) => {
						if (UNREADABLE.includes((error as Error)?.message))
							return null;
						throw itemError(item.id, vaultId);
					});
				entry.orgMeta =
					data === null
						? { revision, dropped: true }
						: { data, itemKeyVersion: version, revision };
			}
			// Every attachment's metadata moves along; the files stay.
			for (const a of item.attachments ?? []) {
				if (a.itemKeyVersion !== item.itemKeyVersion)
					throw itemError(item.id, vaultId);
				const meta = await crypto
					.resealAttachmentMeta(from, to, a.meta, item.id, a.id)
					.catch(() => {
						throw itemError(item.id, vaultId);
					});
				(entry.attachments ??= []).push({
					id: a.id,
					meta,
					itemKeyVersion: version,
				});
			}
			// Every item grant moves to the new item key, wrapped from the
			// own key to each grantee's current key.
			if (item.grants?.length) {
				const wraps = await grantTargets(keys.key.orgId, item.grants);
				entry.senderKeyId = wraps.senderKeyId;
				entry.grants = [];
				for (const { r, to: recipient } of wraps.checked)
					entry.grants.push({
						granteeType: r.granteeType,
						granteeId: r.granteeId,
						keyId: r.keyId,
						envelope: await crypto.wrapItemGrant(
							to,
							wraps.sender,
							recipient,
							item.id,
							version
						),
					});
			}
			return { entry, handle: to };
		} catch (error) {
			if (to !== undefined) release(to);
			throw error;
		} finally {
			release(from);
		}
	}

	// Only the vault of the sync: its items are not needed here.
	const vaultOf = async (vaultId: string) =>
		(await proven(() => api.sync())).vaults.find((v) => v.id === vaultId);

	/// Starts a rotation with a new vault key of this client's own: the
	/// grants, the name and the link are made from it and the current key.
	/// Returns the keys to rotate with, or undefined when another start won.
	async function startFresh(
		v: VaultInfo,
		info: rotationApi.RotationInfo,
		wrapAll: (key: number) => Promise<rotationApi.RotationGrant[]>,
		mine: number
	): Promise<OpenedVaultKeys | undefined> {
		const { fromVersion, toVersion } = info;
		const dto = await vaultOf(v.id);
		const current = dto && (await useItemsStore().openVaultKeys(dto));
		if (
			mine !== epoch ||
			current?.key.orgId !== v.orgId ||
			current.key.version !== fromVersion
		) {
			releaseKeys(current);
			alive(mine);
			throw new Error('ROTATION_KEY_MISSING');
		}
		// The sync may still show the last rotation: its old key is not needed.
		if (current.old) release(current.old.handle);
		const old = current.key;
		const key = await crypto.newSymmetricKey();
		const keys = {
			key: { ...old, handle: key, version: toVersion },
			old: { handle: old.handle, version: fromVersion },
			linked: true,
		};
		try {
			// The current name, re-sealed: never one that did not open.
			const plain = await crypto
				.openVaultName(old.handle, v.id, fromVersion, info.name)
				.catch(() => {
					throw new Error('ROTATION_NAME');
				});
			const name = await crypto.sealVaultName(
				key,
				v.id,
				toVersion,
				plain
			);
			// The picture too; one that does not open is dropped.
			const icon =
				info.icon &&
				(await crypto
					.openVaultIcon(old.handle, v.id, fromVersion, info.icon)
					.then((plain) =>
						crypto.sealVaultIcon(key, v.id, toVersion, plain)
					)
					.catch(() => null));
			// The folder tree is dropped only when it does not open; any
			// other failure (a freed handle, the worker) stops the start.
			let folders: rotationApi.RotationFolders | undefined;
			if (info.folders) {
				const revision = info.foldersRevision ?? 0;
				const tree = await crypto
					.openVaultFolders(
						old.handle,
						v.id,
						fromVersion,
						info.folders
					)
					.catch((error: unknown) => {
						if (UNREADABLE_TREE.includes((error as Error)?.message))
							return null;
						throw error;
					});
				folders = tree
					? {
							data: await crypto.sealVaultFolders(
								key,
								v.id,
								toVersion,
								tree
							),
							revision,
						}
					: { dropped: true, revision };
			}
			const link = await crypto.sealVaultKeyLink(
				old.handle,
				key,
				v.id,
				fromVersion,
				toVersion
			);
			const grants = await wrapAll(key);
			alive(mine);
			await proven(() =>
				rotationApi.startRotation(v.id, {
					fromVersion,
					toVersion,
					name,
					...(icon && { icon }),
					...(folders && { folders }),
					link,
					grants,
				})
			);
			// A second tab of this user may have started first: the server
			// then took this start as a resume and kept the other key.
			const now = await proven(() => rotationApi.getRotation(v.id));
			if (now.rotating?.link !== link) {
				releaseKeys(keys);
				return undefined;
			}
			return keys;
		} catch (error) {
			releaseKeys(keys);
			throw error;
		}
	}

	/// Step 4: a new vault key for every recipient (a private vault: only the
	/// own account key), then the items in batches, then complete. Resumes
	/// the own rotation and takes over one whose heartbeat is older than 10
	/// minutes, with the key from the link.
	async function rotateVault(v: VaultInfo, mine: number) {
		const orgId = v.orgId;
		const info = await proven(() => rotationApi.getRotation(v.id));
		alive(mine);
		const { fromVersion, toVersion, recipients } = info;
		const userId = useSessionStore().user!.id;
		if (info.rotating && info.rotating.by !== userId) {
			const wait =
				Date.parse(info.rotating.heartbeatAt) +
				TAKEOVER_MS -
				Date.now();
			// Another client is at it (an unreadable time counts as fresh).
			if (!(wait <= 0)) {
				later(wait);
				return false;
			}
		}
		// Not due (finished elsewhere, or never stale).
		if ((!info.rotating && !info.keyStale) || toVersion !== fromVersion + 1)
			return false;
		const checked = orgId
			? await targets(orgId, recipients, ['member', 'team', 'org'])
			: ownTarget(recipients);
		const wrapAll = (key: number) =>
			Promise.all(
				checked.map(async ({ r, to }) => ({
					granteeType: r.granteeType,
					granteeId: r.granteeId,
					role: r.role,
					keyId: r.keyId,
					envelope: await crypto.wrapVaultKey(
						key,
						to,
						v.id,
						toVersion
					),
				}))
			);
		let done = 0;
		progress.value = {
			kind: 'vault',
			id: v.id,
			done,
			total: info.remaining,
		};
		let keys: OpenedVaultKeys | undefined;
		if (!info.rotating) {
			keys = await startFresh(v, info, wrapAll, mine);
			if (!keys) return false;
		} else {
			// Resume or takeover: the new key only from the link, opened with
			// the old key of this client's own path.
			const dto = await vaultOf(v.id);
			keys = dto && (await useItemsStore().openVaultKeys(dto));
			if (
				!keys?.linked ||
				keys.key.orgId !== orgId ||
				keys.key.version !== toVersion ||
				keys.old?.version !== fromVersion
			) {
				releaseKeys(keys);
				throw new Error('ROTATION_KEY_MISSING');
			}
		}
		try {
			if (info.rotating) {
				alive(mine);
				await proven(() =>
					rotationApi.startRotation(v.id, { fromVersion, toVersion })
				);
				// The full grant set again: a recipient without a new grant
				// would block `complete`.
				const grants = await wrapAll(keys.key.handle);
				alive(mine);
				await proven(() =>
					rotationApi.putRotationGrants(v.id, { toVersion, grants })
				);
			}
			let remaining = info.remaining;
			let failure: Error | undefined;
			// One sweep goes through the pending items by id; items left
			// behind (conflicts) get another sweep while sweeps make progress.
			let after: string | undefined;
			let swept = 0;
			let sent = false;
			const send = async (batch: RotationItem[]): Promise<void> => {
				if (sent) await pause();
				sent = true;
				alive(mine);
				let result;
				try {
					result = await proven(() =>
						rotationApi.rotateItems(v.id, batch)
					);
				} catch (error) {
					// An attachment came or went since the page was read: that
					// item waits for the next sweep, which reads it again; the
					// rest goes now.
					const rest = batch.filter(
						(e) => e.id !== staleAttachments(error)
					);
					if (rest.length === batch.length) throw error;
					if (rest.length) await send(rest);
					return;
				}
				const applied = batch.length - result.conflicts.length;
				done += applied;
				swept += applied;
				remaining = result.remaining;
				if (mine === epoch)
					progress.value = {
						kind: 'vault',
						id: v.id,
						done,
						total: done + remaining,
					};
			};
			while (remaining > 0) {
				alive(mine);
				const page = await proven(() =>
					rotationApi.pendingItems(v.id, after)
				);
				alive(mine);
				if (!page.items.length) {
					if (!after || !swept) break;
					after = undefined;
					swept = 0;
					continue;
				}
				let batch: RotationItem[] = [];
				let bytes = 0;
				for (const item of page.items) {
					alive(mine);
					after = item.id;
					let entry: RotationItem;
					try {
						const resealed = await reseal(v.id, keys, item);
						release(resealed.handle);
						entry = resealed.entry;
					} catch (error) {
						// One item that cannot move does not hold up the rest.
						if (!(error instanceof Error) || !('itemId' in error))
							throw error;
						failure ??= error;
						continue;
					}
					// Counted as sent, so that a batch never exceeds the body limit.
					const size = JSON.stringify(entry).length;
					if (batch.length && bytes + size > BATCH_BYTES) {
						await send(batch);
						batch = [];
						bytes = 0;
					}
					batch.push(entry);
					bytes += size;
				}
				if (batch.length) await send(batch);
			}
			if (failure) throw failure;
			// Left behind: someone edits meanwhile; a later pass retries.
			if (remaining > 0) return false;
			alive(mine);
			await proven(() => rotationApi.completeRotation(v.id, toVersion));
			return true;
		} finally {
			releaseKeys(keys);
		}
	}

	/// One item of a sync on new keys (`reseal`), with its history, org meta,
	/// attachments and the grantees of its item grants as the server lists
	/// them now (`recipients`, if the caller has them already).
	async function resealOne(
		vaultId: string,
		keys: OpenedVaultKeys,
		data: api.SyncDto,
		item: api.ItemDto & { itemKey: string; data: string },
		recipients?: ItemRecipient[]
	) {
		const history = await proven(() => api.itemHistory(item.id));
		recipients ??= (
			await proven(() => rotationApi.getItemRotation(item.id))
		).recipients;
		const orgMeta = data.orgMetas.find((m) => m.itemId === item.id);
		return reseal(vaultId, keys, {
			...item,
			history,
			orgMeta: orgMeta ?? null,
			attachments: item.attachments?.map((a) => ({
				id: a.id,
				meta: a.meta,
				itemKeyVersion: a.itemKeyVersion,
			})),
			grants: recipients,
		});
	}

	/// Step 5: a new key for one item a revoked item grant left stale, in a
	/// vault this client manages that does not rotate itself (a vault
	/// rotation gives every item a new key anyway). The vault key stays; the
	/// item's data, history, org meta, attachment metadata and remaining
	/// grants move to the new item key. `synced` gives the pass's one sync.
	async function rotateItemKey(
		v: VaultInfo,
		itemId: string,
		mine: number,
		synced: () => Promise<api.SyncDto>
	) {
		const info = await proven(() => rotationApi.getItemRotation(itemId));
		alive(mine);
		if (!info.keyStale || info.vaultKeyVersion !== v.keyVersion)
			return false;
		const data = await synced();
		alive(mine);
		const dto = data.vaults.find((x) => x.id === v.id);
		const item = data.items.find(
			(i) => i.id === itemId && i.vaultId === v.id
		);
		if (
			!dto ||
			dto.rotating ||
			!item?.itemKey ||
			item.data === null ||
			item.vaultKeyVersion !== dto.keyVersion
		)
			return false;
		progress.value = { kind: 'item', id: itemId, done: 0, total: 1 };
		const opened = await useItemsStore().openVaultKeys(dto);
		if (!opened || opened.key.version !== dto.keyVersion) {
			releaseKeys(opened);
			throw new Error('ROTATION_KEY_MISSING');
		}
		try {
			// The vault key stays: the item moves from it to itself.
			const { entry, handle } = await resealOne(
				v.id,
				{
					key: opened.key,
					old: { handle: opened.key.handle, version: dto.keyVersion },
					linked: true,
				},
				data,
				{ ...item, itemKey: item.itemKey, data: item.data },
				info.recipients
			);
			release(handle);
			alive(mine);
			await proven(() => rotationApi.rotateItemKey(itemId, entry));
			return true;
		} finally {
			releaseKeys(opened);
		}
	}

	/// For `items.save`: the item's current key, after rotating the item if
	/// it is still on the old vault key (a writer may). During a rotation only
	/// with the new key from the link. `from` is the revision it was at,
	/// `revision` the one it has now. The caller owns `handle`.
	async function rotateItem(vaultId: string, itemId: string) {
		for (let attempt = 0; ; attempt++) {
			const data = await proven(() => api.sync());
			const dto = data.vaults.find((v) => v.id === vaultId);
			const item = data.items.find(
				(i) => i.id === itemId && i.vaultId === vaultId
			);
			const keys = dto && (await useItemsStore().openVaultKeys(dto));
			try {
				if (!keys || !item?.itemKey || item.data === null)
					throw new Error('ITEM_UNREADABLE');
				if (dto.rotating && !keys.linked)
					throw new Error('ROTATION_KEY_MISSING');
				const at = { from: item.revision, revision: item.revision };
				if (item.vaultKeyVersion === keys.key.version)
					return {
						...at,
						version: item.itemKeyVersion,
						handle: await crypto.openItemKey(
							keys.key.handle,
							item.itemKey,
							vaultId,
							item.vaultKeyVersion
						),
					};
				const { entry, handle } = await resealOne(vaultId, keys, data, {
					...item,
					itemKey: item.itemKey,
					data: item.data,
				});
				const result = await proven(() =>
					rotationApi.rotateItems(vaultId, [entry])
				).catch((error: unknown) => {
					release(handle);
					// An attachment came or went: read it again, once.
					if (!attempt && staleAttachments(error) === itemId)
						return null;
					throw error;
				});
				if (!result) continue;
				if (!result.conflicts.length)
					return {
						...at,
						revision: item.revision + 1,
						version: entry.itemKeyVersion,
						handle,
					};
				release(handle);
				// The engine or someone else got there first: look again once.
				if (attempt) throw new Error('ROTATION_CONFLICT');
			} finally {
				releaseKeys(keys);
			}
		}
	}

	// A rotation of another client (look again once it could be taken over),
	// or the server's rate limit: reload after `ms`, at least `floor`. The
	// earlier of two wins (the pass after it asks for the later one again);
	// a reload the rate limit refuses is tried again after its wait.
	function later(ms: number, floor = 60_000) {
		const wait = Math.max(ms, floor);
		if (retry !== undefined && retryAt <= Date.now() + wait) return;
		clearTimeout(retry);
		retryAt = Date.now() + wait;
		retry = setTimeout(() => {
			retry = undefined;
			void useItemsStore()
				.load()
				.catch((error: unknown) => {
					const backoff = backoffOf(error);
					if (backoff === undefined) return;
					quietUntil = Date.now() + backoff;
					later(backoff, 0);
				});
		}, wait);
	}

	async function pass(mine: number) {
		const orgs = useOrgsStore();
		const teams = useTeamsStore();
		const items = useItemsStore();
		memberLists = new Map();
		people = undefined;
		// Locked, held off by the rate limit, or an account key rotation in
		// this tab (it must not race a wrap to the account key): the pass ends.
		const stopped = () =>
			mine !== epoch ||
			Date.now() < quietUntil ||
			useVaultStore().accountRotating;
		// `true`: keys changed; with `reload` the reload opens them for the
		// next step. A 429 is no failure: the pass stops and is retried later.
		const step = async (
			subject: string,
			action: () => Promise<boolean>,
			reload = true
		) => {
			try {
				const changed = await action();
				if (changed && reload && mine === epoch) await items.load();
				if (mine === epoch) errors.value.delete(subject);
				return changed;
			} catch (error) {
				const backoff = backoffOf(error);
				if (mine !== epoch) return false;
				if (backoff !== undefined) {
					quietUntil = Date.now() + backoff;
					later(backoff, 0);
					// Not a failure of the subject: an older one is stale.
					errors.value.delete(subject);
				} else if (WAIT.includes(errorCode(error) ?? ''))
					errors.value.delete(subject);
				else if (!errors.value.has(subject))
					errors.value.set(subject, error);
				return false;
			} finally {
				if (mine === epoch) progress.value = null;
			}
		};
		// Own stale membership keys first: the org and team keys below are
		// wrapped only to fresh ones, the own included.
		for (const org of orgs.orgs) {
			if (stopped()) return;
			if (org.membership.key?.stale)
				await step(`membership:${org.id}`, () =>
					rotateMembership(org.id, mine)
				);
		}
		for (const org of orgs.orgs) {
			if (stopped()) return;
			const key = org.orgKey;
			// Stale and held here, or held by nobody (no own grant: the
			// server tells whether it is orphaned).
			if (
				org.role !== 'member' &&
				key &&
				((key.stale &&
					orgs.openedOrgKey(org.id)?.keyId === key.keyId) ||
					!key.grant)
			)
				await step(`org:${org.id}`, () => rekeyOrg(org.id, mine));
		}
		for (const org of orgs.orgs)
			for (const team of teams.teams(org.id)) {
				if (stopped()) return;
				const ref = teams.teamKey(team.id);
				if (
					team.key?.stale &&
					ref?.orgId === org.id &&
					ref.keyId === team.key.keyId
				)
					await step(`team:${team.id}`, () =>
						rotateTeam(team.id, org.id, mine)
					);
			}
		// A private vault too (`orgId` null). One reload after all vaults: no
		// vault step needs another's keys.
		let rotated = false;
		const memberOf = (orgId: string | null) =>
			orgs.orgs.find((o) => o.id === orgId)?.role === 'member';
		// Members hold manage on their org's data vault (team grant), but only
		// owners and admins may rotate it (403 DV-ROLE).
		const due = [
			...items.vaults,
			...items.dataVaults.filter((v) => !memberOf(v.orgId)),
		];
		for (const v of due) {
			if (stopped()) break;
			if (v.role === 'manage' && (v.keyStale || v.rotating))
				rotated =
					(await step(
						`vault:${v.id}`,
						() =>
							rotateVault(v, mine).catch((error: unknown) => {
								// The folder tree changed since it was read:
								// nothing started, read all of it once more.
								if (errorCode(error) !== 'RO-FOLD') throw error;
								alive(mine);
								return rotateVault(v, mine);
							}),
						false
					)) || rotated;
		}
		// Items a revoked item grant left stale, in vaults that do not rotate
		// anyway. One sync for all of them; after a failure (the item may have
		// changed) the next item reads it again.
		let synced: Promise<api.SyncDto> | undefined;
		const syncOnce = () => (synced ??= proven(() => api.sync()));
		for (const id of [...items.staleItems]) {
			if (stopped()) break;
			const vaultId = (items.items.get(id) ?? items.unreadable.get(id))
				?.vaultId;
			const v = items.vaults.find((x) => x.id === vaultId);
			if (v?.role === 'manage' && !v.keyStale && !v.rotating)
				rotated =
					(await step(
						`item:${id}`,
						() =>
							rotateItemKey(v, id, mine, syncOnce).catch(
								(error: unknown) => {
									synced = undefined;
									throw error;
								}
							),
						false
					)) || rotated;
		}
		if (rotated && !stopped())
			await step('reload', async () => {
				await items.load();
				return false;
			});
	}

	/// After each sync while unlocked (`orgs.afterSync`): stale own
	/// membership keys, then stale or orphaned org keys, then stale team
	/// keys, then vaults. One pass at a time; a
	/// sync during a pass asks for one more after it.
	async function run() {
		if (running.value) {
			again = true;
			return;
		}
		// Rate limited: the reload scheduled by `later` runs it. An account
		// key rotation runs the engine when it ends.
		if (Date.now() < quietUntil || useVaultStore().accountRotating) return;
		const mine = epoch;
		running.value = true;
		errors.value = new Map();
		retried = new Set();
		try {
			do {
				again = false;
				await pass(mine);
			} while (again && mine === epoch && Date.now() >= quietUntil);
		} finally {
			if (mine === epoch) {
				running.value = false;
				progress.value = null;
			}
		}
	}

	/// On lock (through the orgs store): a running pass stops after the call
	/// in flight; every handle it opened is released on the way out.
	function clear() {
		epoch++;
		clearTimeout(retry);
		retry = undefined;
		quietUntil = 0;
		again = false;
		running.value = false;
		progress.value = null;
		errors.value = new Map();
		retried = new Set();
	}

	/// The failure of one org, team, vault or item, for its own status line.
	const errorOf = (kind: RotationProgress['kind'], id: string) =>
		errors.value.get(`${kind}:${id}`);

	return {
		progress,
		lastError,
		errors,
		errorOf,
		running,
		run,
		rotateItem,
		clear,
	};
});
