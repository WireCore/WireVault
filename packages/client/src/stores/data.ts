import type {
	CollectionDefJs,
	DataRecordJs,
	TemplateDefJs,
} from '@wirevault/core-wasm';
import { defineStore } from 'pinia';
import { cryptoApi as crypto } from '../crypto/cryptoApi';
import { errorCode } from '../lib/errors';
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
		if (!found) {
			await items
				.createDataVault(orgIdOf(scope) ?? undefined)
				.catch((error: unknown) => {
					// Another tab or manager was first: the reload shows it.
					if (errorCode(error) !== 'DV-EX') throw error;
				});
			await items.load();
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
		draft: DataRecordJs
	) {
		if (!canEdit(scope)) throw new Error('DV-ROLE');
		const current = id ? stored(scope, id) : undefined;
		// A plain copy the worker can receive (editor drafts are reactive).
		const record = JSON.parse(JSON.stringify(draft)) as DataRecordJs;
		// Checked before anything is created, sealed or sent.
		await crypto.dataRecordToJson(record);
		const vaultId = await ensureDataVault(scope);
		try {
			return (
				await items.putRecord(
					vaultId,
					id ?? uuidv7(),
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

	/// Creates (`id` null) or renames a collection; unknown keys stay.
	function saveCollection(scope: DataScope, id: string | null, name: string) {
		const current = id ? stored(scope, id).record : undefined;
		if (current && current.kind !== 'collection')
			throw new Error('ITEM_NOT_FOUND');
		return put(scope, id, { ...current, kind: 'collection', name });
	}

	/// Moves a record to the trash of its data vault.
	async function remove(scope: DataScope, id: string) {
		if (!canEdit(scope)) throw new Error('DV-ROLE');
		stored(scope, id);
		await items.trashRecord(id).catch(conflict);
	}

	return {
		templates,
		collections,
		canEdit,
		templateFor,
		ensureDataVault,
		saveTemplate,
		deleteTemplate: remove,
		saveCollection,
		deleteCollection: remove,
	};
});
