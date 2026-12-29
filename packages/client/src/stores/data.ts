import type {
	CollectionDefJs,
	DataRecordJs,
	TemplateDefJs,
} from '@wirevault/core-wasm';
import { defineStore } from 'pinia';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
import { onlineOnly } from '../lib/offlineCache';
import { subtree, type Node } from '../lib/tree';
import { uuidv7 } from '../lib/uuid';
import { useItemsStore } from './items';
import { useOrgsStore } from './orgs';

/// Whose data vault: the user's own or that of org `orgId`.
export type DataScope = { kind: 'user' } | { kind: 'org'; orgId: string };
export type TemplateDef = TemplateDefJs;
export type CollectionDef = CollectionDefJs;
/// A record of a data vault: its item id (`t:<id>` names a template as an
/// item type) and the revision a change must name.
export type DataEntry<T> = { id: string; revision: number; def: T };

/// Templates (custom item types) and collections, kept as records in the
/// hidden data vaults (one per user, one per org). The records are loaded
/// by the items store with everything else.
export const useDataStore = defineStore('data', () => {
	const items = useItemsStore();

	const orgIdOf = (scope: DataScope) =>
		scope.kind === 'org' ? scope.orgId : null;
	const vaultOf = (scope: DataScope) =>
		items.dataVaults.find((v) => v.orgId === orgIdOf(scope));

	function list<K extends DataRecordJs['kind']>(scope: DataScope, kind: K) {
		const vaultId = vaultOf(scope)?.id;
		return [...items.records.values()]
			.filter(
				(r) =>
					r.vaultId === vaultId &&
					!r.deletedAt &&
					r.record.kind === kind
			)
			.map((r) => ({
				id: r.id,
				revision: r.revision,
				def: r.record as Extract<DataRecordJs, { kind: K }>,
			}))
			.sort((a, b) => a.def.name.localeCompare(b.def.name));
	}

	const templates = (scope: DataScope): DataEntry<TemplateDef>[] =>
		list(scope, 'template');
	const collections = (scope: DataScope): DataEntry<CollectionDef>[] =>
		list(scope, 'collection');

	/// The collections of `scope` for `lib/tree`.
	const collectionNodes = (scope: DataScope): Node[] =>
		collections(scope).map(({ id, def }) => ({
			id,
			parentId: def.parentId ?? null,
			name: def.name,
			icon: def.icon,
		}));

	/// The user writes the own data vault; an org's only its owners and
	/// admins (the server answers DV-ROLE to members). Not while WireCloud
	/// suspended the area (409 WC-SUS).
	const canEdit = (scope: DataScope) => {
		if (scope.kind === 'user') return !items.wirecloud?.privateSuspended;
		const org = useOrgsStore().orgs.find((o) => o.id === scope.orgId);
		return (
			['owner', 'admin'].includes(org?.role ?? '') &&
			!org?.wirecloud?.suspended
		);
	};

	/// The template of item type `t:<id>`: an own one, or one of the org of
	/// vault `vaultId`; null for a built-in type or one not readable here.
	function templateFor(
		itemType: string,
		vaultId: string
	): TemplateDef | null {
		if (!itemType.startsWith('t:')) return null;
		const found = items.records.get(itemType.slice(2));
		const orgId = items.vaults.find((v) => v.id === vaultId)?.orgId;
		const own = [vaultOf({ kind: 'user' })?.id];
		if (orgId) own.push(vaultOf({ kind: 'org', orgId })?.id);
		return found &&
			!found.deletedAt &&
			found.record.kind === 'template' &&
			own.includes(found.vaultId)
			? found.record
			: null;
	}

	/// The data vault of `scope`, created on first use. An org's is created
	/// together with its all-members team grant (role `manage`), so only
	/// while that team's key is ready here (TEAM_KEY_NOT_READY otherwise).
	async function ensureDataVault(scope: DataScope): Promise<string> {
		let found = vaultOf(scope);
		// Only the old account key opens it (after a recovery): it is among
		// the locked data, not missing.
		if (!found && scope.kind === 'user' && items.locked.some((v) => v.data))
			throw new Error('DATA_VAULT_LOCKED');
		if (!found) {
			const alive = items.unlockCheck();
			await items
				.createDataVault(orgIdOf(scope) ?? undefined)
				.catch((error: unknown) => {
					// Another tab or manager was first: the reload shows it.
					if (errorCode(error) !== 'DV-EX') throw error;
				});
			await items.load();
			// Locked meanwhile: what is loaded now may be another account's.
			if (!alive()) throw new Error('NOT_LOADED');
			found = vaultOf(scope);
			// It exists, but does not open here (yet).
			if (!found) throw new Error('DV-EX');
		}
		return found.id;
	}

	// A 409: changed elsewhere meanwhile. Nothing is merged or overwritten.
	async function conflict(error: unknown): Promise<never> {
		if (errorCode(error) !== 'S-CF') throw error;
		await items.load();
		throw new Error('CONFLICT');
	}

	const stored = (scope: DataScope, id: string) => {
		const entry = items.records.get(id);
		if (!entry || entry.vaultId !== vaultOf(scope)?.id)
			throw new Error('ITEM_NOT_FOUND');
		return entry;
	};

	async function put(
		scope: DataScope,
		id: string | null,
		draft: DataRecordJs,
		newId = uuidv7()
	) {
		if (!canEdit(scope)) throw new Error('DV-ROLE');
		const current = id ? stored(scope, id) : undefined;
		// Deleted meanwhile (elsewhere): deleting is final.
		if (current?.deletedAt) throw new Error('ITEM_NOT_FOUND');
		// A plain copy the worker can receive (editor drafts are reactive).
		const record = JSON.parse(JSON.stringify(draft)) as DataRecordJs;
		const alive = items.unlockCheck();
		// Checked before anything is created, sealed or sent.
		await crypto.dataRecordToJson(record);
		if (!alive()) throw new Error('NOT_LOADED');
		const vaultId = await ensureDataVault(scope);
		try {
			return (
				await items.putRecord(
					vaultId,
					id ?? newId,
					current?.revision ?? 0,
					record
				)
			).id;
		} catch (error) {
			return conflict(error);
		}
	}

	/// Saves template `id` (null: a new one) as version `def.version` + 1
	/// (1 for a new one). `def.version` must be the stored one: a draft from
	/// an older version is refused with CONFLICT, as is a 409 after a reload.
	async function saveTemplate(
		scope: DataScope,
		id: string | null,
		def: TemplateDef
	) {
		const current = id ? stored(scope, id) : undefined;
		if (
			current &&
			(current.record.kind !== 'template' ||
				current.record.version !== def.version)
		)
			throw new Error('CONFLICT');
		return put(scope, id, {
			...def,
			kind: 'template',
			version: current ? def.version + 1 : 1,
		});
	}

	/// Creates (`id` null), renames or moves a collection; unknown keys stay.
	/// `parentId`: the collection it lies in (null: the top level), never
	/// itself or one below it (`COLLECTION_CYCLE`). `newId` creates it under
	/// that id; one another device made under it first counts as made and
	/// stays as it is. `icon`: its picture or icon (null: none), unset to
	/// leave it.
	async function saveCollection(
		scope: DataScope,
		id: string | null,
		name: string,
		parentId: string | null,
		newId?: string,
		icon?: string | null
	) {
		const current = id ? stored(scope, id).record : undefined;
		if (current && current.kind !== 'collection')
			throw new Error('ITEM_NOT_FOUND');
		// Only for a new parent: a circle someone else made blocks no rename.
		if (
			id &&
			parentId &&
			parentId !== current?.parentId &&
			subtree(id, collectionNodes(scope)).has(parentId)
		)
			throw new Error('COLLECTION_CYCLE');
		const record = {
			...current,
			kind: 'collection' as const,
			name,
			parentId: parentId ?? undefined,
			...(icon !== undefined && { icon: icon ?? undefined }),
		};
		try {
			return await put(scope, id, record, newId);
		} catch (error) {
			if (!newId || errorCode(error) !== 'IT-EX')
				return onlineOnly(error);
			await items.load();
			if (!collections(scope).some((c) => c.id === newId)) throw error;
			return newId;
		}
	}

	/// Deletes a template or collection for good: a data vault has no trash.
	/// A collection's sublevels go first, the lowest ones before the others,
	/// so a failure on the way leaves none without its parent.
	async function remove(
		scope: DataScope,
		id: string,
		kind: DataRecordJs['kind']
	) {
		if (!canEdit(scope)) throw new Error('DV-ROLE');
		if (stored(scope, id).record.kind !== kind)
			throw new Error('ITEM_NOT_FOUND');
		const ids =
			kind === 'collection'
				? [...subtree(id, collectionNodes(scope))].reverse()
				: [id];
		for (const each of ids) await items.purgeRecord(each).catch(conflict);
	}

	/// Records still in the trash (from before deleting was final, or a purge
	/// that failed) go for good, in the data vaults this client may write.
	async function purgeTrashed() {
		for (const r of [...items.records.values()]) {
			const orgId = items.dataVaults.find(
				(v) => v.id === r.vaultId
			)?.orgId;
			if (!r.deletedAt || orgId === undefined) continue;
			if (!canEdit(orgId ? { kind: 'org', orgId } : { kind: 'user' }))
				continue;
			// Another client may be first; the next sync tries again.
			await items.purgeRecord(r.id).catch(() => {});
		}
	}

	return {
		templates,
		collections,
		collectionNodes,
		canEdit,
		templateFor,
		ensureDataVault,
		saveTemplate,
		deleteTemplate: (scope: DataScope, id: string) =>
			remove(scope, id, 'template'),
		saveCollection,
		deleteCollection: (scope: DataScope, id: string) =>
			remove(scope, id, 'collection').catch(onlineOnly),
		purgeTrashed,
	};
});
