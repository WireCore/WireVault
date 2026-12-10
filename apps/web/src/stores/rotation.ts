import { defineStore } from 'pinia';
import { ref } from 'vue';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
import * as orgApi from '../lib/orgApi';
import type { MemberDto } from '../lib/orgApi';
import * as rotationApi from '../lib/rotationApi';
import type { RotationItem } from '../lib/rotationApi';
import * as api from '../lib/vaultApi';
import { fromB64, toB64 } from '../lib/vaultApi';
import type { HistoryDto, ItemDto } from '../lib/vaultApi';
import { useItemsStore, type OpenedVaultKeys, type VaultInfo } from './items';
import { useOrgsStore } from './orgs';
import { useSessionStore } from './session';
import { useTeamsStore } from './teams';
import { useVaultStore } from './vault';

/// What rotates right now: `done` of `total` items of a vault; an org or
/// team key counts as one.
export type RotationProgress = {
	kind: 'org' | 'team' | 'vault';
	id: string;
	done: number;
	total: number;
};

const BATCH_ITEMS = 50;
// The server takes 4 MiB per batch; the rest is room for the JSON around the
// blobs. One item is at most 3.5 MiB, so each fits alone.
const BATCH_BYTES = 3.75 * 1024 * 1024;
// Without a batch for this long, another manager may take over.
const TAKEOVER_MS = 10 * 60_000;
// Not now: another client rotates, or an org or team key must go first.
const WAIT = ['RO-RUN', 'RO-ORD'];

type Recipient = {
	granteeType: string;
	granteeId: string;
	keyId: number;
	publicKey: string;
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export const useRotationStore = defineStore('rotation', () => {
	const progress = ref<RotationProgress | null>(null);
	const lastError = ref<unknown>(null);
	const running = ref(false);
	// A sync during a pass: one more pass after it.
	let again = false;
	// Raised by `clear` (lock): a pass stops at its next step.
	let epoch = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;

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
	/// here), a team's from the sync, the org's as opened and verified here.
	/// Anything else refuses the whole set, before anything is wrapped.
	async function targets<R extends Recipient>(
		orgId: string,
		recipients: R[],
		types: string[],
		managersOnly = false
	) {
		const orgs = useOrgsStore();
		const org = orgs.orgs.find((o) => o.id === orgId);
		const own = orgs.membershipHandle(orgId);
		const orgKey = orgs.openedOrgKey(orgId);
		let members: MemberDto[] | undefined;
		const seen = new Set<string>();
		const result: { r: R; to: Uint8Array }[] = [];
		for (const r of recipients) {
			const id = `${r.granteeType}:${r.granteeId}`;
			let to: string | undefined;
			if (r.granteeType === 'member') {
				members ??= await proven(() => orgApi.listMembers(orgId));
				const m = members.find((x) => x.memberId === r.granteeId);
				const listed =
					m?.key &&
					m.key.keyId === r.keyId &&
					m.key.publicKey === r.publicKey &&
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
			} else if (
				r.granteeType === 'org' &&
				r.granteeId === orgId &&
				orgKey?.keyId === r.keyId &&
				orgKey.publicKey === r.publicKey
			)
				to = r.publicKey;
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

	// Under D36 the org is a recipient: only a client holding the org key
	// can check it, the others leave the rotation to an org manager.
	const needsOrgKey = (orgId: string, recipients: Recipient[]) =>
		recipients.some((r) => r.granteeType === 'org') &&
		!useOrgsStore().openedOrgKey(orgId);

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
				const ref =
					keys?.key.orgId === orgId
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

	/// Step 1: a new org key for a stale one this client holds, wrapped to
	/// the org managers, with the team keys and vault keys moved along.
	async function rekeyOrg(orgId: string, mine: number) {
		const orgs = useOrgsStore();
		const opened = orgs.openedOrgKey(orgId);
		const info = await proven(() => rotationApi.getRekey(orgId));
		alive(mine);
		// An orphaned key is no rotation: nobody holds it.
		if (
			!opened ||
			info.orphaned ||
			!info.stale ||
			info.fromKeyId !== opened.keyId ||
			info.toKeyId !== info.fromKeyId + 1
		)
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
			true
		);
		const pair = await crypto.newKeyPair();
		try {
			const grants = await Promise.all(
				recipients.map(async ({ r, to }) => ({
					memberId: r.granteeId,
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
			const vaultOrgGrants = await rewrapVaults(
				orgId,
				info.vaults,
				pair.publicKey,
				mine
			);
			alive(mine);
			await proven(() =>
				rotationApi.rekey(orgId, {
					keyId: info.toKeyId,
					publicKey: toB64(pair.publicKey),
					grants,
					teamOrgGrants,
					vaultOrgGrants,
				})
			);
		} finally {
			release(pair.handle);
		}
		return true;
	}

	/// Step 2: a new team key for a stale one this client opened, wrapped to
	/// the team members (and the org key under D36), with the team's vault
	/// grants moved to it.
	async function rotateTeam(teamId: string, orgId: string, mine: number) {
		const info = await proven(() => rotationApi.getTeamRotation(teamId));
		alive(mine);
		const ref = useTeamsStore().teamKey(teamId);
		if (
			ref?.orgId !== orgId ||
			info.fromKeyId !== ref.keyId ||
			info.toKeyId !== ref.keyId + 1 ||
			needsOrgKey(orgId, info.recipients)
		)
			return false;
		progress.value = { kind: 'team', id: teamId, done: 0, total: 1 };
		const recipients = await targets(orgId, info.recipients, [
			'member',
			'org',
		]);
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
			);
		} finally {
			release(pair.handle);
		}
		return true;
	}

	/// One item on the new keys: a new item key sealed under the new vault
	/// key, its data and every history entry re-encrypted in the worker. The
	/// caller owns `handle`, the new item key.
	async function reseal(
		vaultId: string,
		keys: OpenedVaultKeys,
		item: ItemDto,
		history: HistoryDto[]
	) {
		const old =
			keys.old?.version === item.vaultKeyVersion ? keys.old : null;
		// The history is on the item's key; a different one cannot be moved.
		if (
			!old ||
			item.itemKey === null ||
			item.data === null ||
			history.some((h) => h.itemKeyVersion !== item.itemKeyVersion)
		)
			throw new Error('ROTATION_ITEM');
		const from = await crypto.openItemKey(
			old.handle,
			item.itemKey,
			vaultId,
			item.vaultKeyVersion
		);
		let to: number | undefined;
		try {
			to = await crypto.newSymmetricKey();
			const version = item.itemKeyVersion + 1;
			const blob = (data: string, oldVersion: number, schema: number) =>
				crypto.resealItemBlob(
					from,
					to!,
					data,
					item.id,
					oldVersion,
					version,
					schema
				);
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
			for (const h of history)
				entry.history.push({
					revision: h.revision,
					data: await blob(h.data, h.itemKeyVersion, h.schemaVersion),
					itemKeyVersion: version,
				});
			return { entry, handle: to };
		} catch (error) {
			if (to !== undefined) release(to);
			throw error;
		} finally {
			release(from);
		}
	}

	/// The sync's view of one vault, keeping only the next batch's items:
	/// the rest of the ciphertext is dropped right here.
	async function nextItems(vaultId: string, fromVersion: number) {
		const data = await proven(() => api.sync());
		return {
			dto: data.vaults.find((v) => v.id === vaultId),
			todo: data.items
				.filter(
					(i) =>
						i.vaultId === vaultId &&
						i.purgedAt === null &&
						i.vaultKeyVersion === fromVersion
				)
				.slice(0, BATCH_ITEMS),
		};
	}

	/// Step 3: a new vault key for every recipient, then the items in
	/// batches, then complete. Resumes the own rotation and takes over one
	/// whose heartbeat is older than 10 minutes.
	async function rotateVault(v: VaultInfo, mine: number) {
		const orgId = v.orgId!;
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
		// Finished elsewhere since the last sync: nothing to start.
		if (
			(!info.rotating && !v.keyStale) ||
			toVersion !== fromVersion + 1 ||
			needsOrgKey(orgId, recipients)
		)
			return false;
		const checked = await targets(orgId, recipients, [
			'member',
			'team',
			'org',
		]);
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
		if (!info.rotating) {
			const key = await crypto.newSymmetricKey();
			try {
				const grants = await wrapAll(key);
				const name = await crypto.sealVaultName(
					key,
					v.id,
					toVersion,
					v.name
				);
				alive(mine);
				await proven(() =>
					rotationApi.startRotation(v.id, {
						fromVersion,
						toVersion,
						name,
						grants,
					})
				);
			} finally {
				// The batches use the key the server holds (a second tab may
				// have started first): the sync's grant opens it.
				release(key);
			}
		} else {
			alive(mine);
			await proven(() =>
				rotationApi.startRotation(v.id, { fromVersion, toVersion })
			);
		}
		// After a resume or takeover the full grant set is sent again: a
		// recipient without a new grant would block `complete`.
		let filled = !info.rotating;
		for (let first = true; ; first = false) {
			// The page stays usable between batches.
			if (!first) await tick();
			alive(mine);
			const { dto, todo } = await nextItems(v.id, fromVersion);
			alive(mine);
			const keys = dto && (await useItemsStore().openVaultKeys(dto));
			try {
				alive(mine);
				// Only the key of `toVersion` the server holds, opened through
				// this org's chain, and the old key of the same path.
				if (keys?.key.orgId !== orgId || keys.key.version !== toVersion)
					throw new Error('ROTATION_KEY_MISSING');
				if (!filled) {
					const grants = await wrapAll(keys.key.handle);
					alive(mine);
					await proven(() =>
						rotationApi.putRotationGrants(v.id, {
							toVersion,
							grants,
						})
					);
					filled = true;
				}
				if (!todo.length) break;
				const batch: RotationItem[] = [];
				let bytes = 0;
				for (const item of todo) {
					alive(mine);
					const history = await proven(() =>
						api.itemHistory(item.id)
					);
					const size = [
						item.data,
						item.itemKey,
						...history.map((h) => h.data),
					].reduce((n, d) => n + (d?.length ?? 0), 0);
					if (batch.length && bytes + size > BATCH_BYTES) break;
					bytes += size;
					const { entry, handle } = await reseal(
						v.id,
						keys,
						item,
						history
					);
					release(handle);
					batch.push(entry);
				}
				alive(mine);
				const result = await proven(() =>
					rotationApi.rotateItems(v.id, batch)
				);
				const applied = batch.length - result.conflicts.length;
				done += applied;
				if (mine === epoch)
					progress.value = {
						kind: 'vault',
						id: v.id,
						done,
						total: done + result.remaining,
					};
				if (result.remaining === 0) break;
				// Only conflicts: someone edits meanwhile; a later pass retries.
				if (!applied) return false;
			} finally {
				releaseKeys(keys);
			}
		}
		alive(mine);
		await proven(() => rotationApi.completeRotation(v.id, toVersion));
		return true;
	}

	/// For `items.save`: the item's current key, after rotating the item if
	/// it is still on the old vault key (a writer may). `from` is the revision
	/// it was at, `revision` the one it has now. The caller owns `handle`.
	async function rotateItem(vaultId: string, itemId: string) {
		for (let attempt = 0; ; attempt++) {
			const data = await proven(() => api.sync());
			const dto = data.vaults.find((v) => v.id === vaultId);
			const item = data.items.find(
				(i) => i.id === itemId && i.vaultId === vaultId
			);
			const keys = dto && (await useItemsStore().openVaultKeys(dto));
			try {
				if (!keys || !item?.itemKey) throw new Error('ITEM_UNREADABLE');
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
				const history = await proven(() => api.itemHistory(itemId));
				const { entry, handle } = await reseal(
					vaultId,
					keys,
					item,
					history
				);
				const result = await proven(() =>
					rotationApi.rotateItems(vaultId, [entry])
				).catch((error: unknown) => {
					release(handle);
					throw error;
				});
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

	// A rotation of another client: look again once it could be taken over.
	function later(ms: number) {
		if (retry !== undefined) return;
		retry = setTimeout(
			() => {
				retry = undefined;
				void useItemsStore()
					.load()
					.catch(() => {});
			},
			Math.max(ms, 60_000)
		);
	}

	async function pass(mine: number) {
		const orgs = useOrgsStore();
		const teams = useTeamsStore();
		const items = useItemsStore();
		// `true`: keys changed; the reload opens them for the next step.
		const step = async (action: () => Promise<boolean>) => {
			try {
				if ((await action()) && mine === epoch) await items.load();
			} catch (error) {
				if (mine === epoch && !WAIT.includes(errorCode(error) ?? ''))
					lastError.value ??= error;
			} finally {
				if (mine === epoch) progress.value = null;
			}
		};
		for (const org of orgs.orgs) {
			if (mine !== epoch) return;
			const key = org.orgKey;
			if (
				org.role !== 'member' &&
				key?.stale &&
				orgs.openedOrgKey(org.id)?.keyId === key.keyId
			)
				await step(() => rekeyOrg(org.id, mine));
		}
		for (const org of orgs.orgs)
			for (const team of teams.teams(org.id)) {
				if (mine !== epoch) return;
				const ref = teams.teamKey(team.id);
				if (
					team.key?.stale &&
					ref?.orgId === org.id &&
					ref.keyId === team.key.keyId
				)
					await step(() => rotateTeam(team.id, org.id, mine));
			}
		// Never a private vault: `orgId` is the org whose chain opened it.
		for (const v of items.vaults) {
			if (mine !== epoch) return;
			if (v.orgId && v.role === 'manage' && (v.keyStale || v.rotating))
				await step(() => rotateVault(v, mine));
		}
	}

	/// After each sync while unlocked (`orgs.afterSync`): stale org keys,
	/// then stale team keys, then vaults. One pass at a time; a sync during
	/// a pass asks for one more after it.
	async function run() {
		if (running.value) {
			again = true;
			return;
		}
		const mine = epoch;
		running.value = true;
		lastError.value = null;
		try {
			do {
				again = false;
				await pass(mine);
			} while (again && mine === epoch);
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
		again = false;
		running.value = false;
		progress.value = null;
		lastError.value = null;
	}

	return { progress, lastError, running, run, rotateItem, clear };
});
