<script setup lang="ts">
	import {
		computed,
		nextTick,
		onMounted,
		onUnmounted,
		ref,
		watch,
	} from 'vue';
	import { storeToRefs } from 'pinia';
	import { useI18n } from 'vue-i18n';
	import {
		onBeforeRouteLeave,
		onBeforeRouteUpdate,
		useRoute,
		useRouter,
	} from 'vue-router';
	import {
		ArrowDownUp,
		Ellipsis,
		FolderInput,
		FolderPlus,
		ListChecks,
		ListFilter,
		Pencil,
		Plus,
		Search,
		Tag,
		Trash2,
		Users,
		Vault,
		X,
	} from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		EmptyState,
		IconButton,
		Input,
		Menu,
		Popover,
		PopoverContent,
		PopoverTrigger,
		Tooltip,
		confirm,
		type MenuEntry,
	} from '@wirecore/wirelayer-vue';
	import AppFrame from '../components/layout/AppFrame.vue';
	import { useNavStore, type NavAction } from '../components/layout/nav';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import OwnIcon from '@wirevault/ui/OwnIcon.vue';
	import { pathOf, subtree } from '@wirevault/client/lib/tree';
	import BulkBar from '../components/vault/BulkBar.vue';
	import CollectionDialog from '../components/vault/CollectionDialog.vue';
	import FolderDialog from '../components/vault/FolderDialog.vue';
	import ItemEditor from '../components/vault/ItemEditor.vue';
	import ItemDetail from '../components/vault/ItemDetail.vue';
	import ItemList from '../components/vault/ItemList.vue';
	import LockedVaults from '../components/vault/LockedVaults.vue';
	import MembershipRecovery from '../components/org/MembershipRecovery.vue';
	import RotationStatus from '../components/vault/RotationStatus.vue';
	import ShareDialog from '../components/vault/ShareDialog.vue';
	import { typeIcon } from '../components/vault/typeIcons';
	import TypeChooser from '../components/vault/TypeChooser.vue';
	import VaultDialog from '../components/vault/VaultDialog.vue';
	import WireCloudNotices from '../components/vault/WireCloudNotices.vue';
	import { useAppHost } from '../host';
	import {
		canWrite,
		targetVault,
		visible,
		type Sort,
	} from '../components/vault/model';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { BUILTIN_TYPES } from '@wirevault/ui/itemTypes';
	import {
		useDataStore,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useEmergencyStore } from '@wirevault/client/stores/emergency';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useVaultStore } from '@wirevault/client/stores/vault';

	type LevelAction = 'new' | 'rename' | 'move' | 'delete';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const host = useAppHost();
	const items = useItemsStore();
	const vault = useVaultStore();
	const orgs = useOrgsStore();

	// The sidebar's filter; back to all items when the page is left.
	const nav = useNavStore();
	const { filter } = storeToRefs(nav);
	onUnmounted(() => (filter.value = { kind: 'all' }));
	const query = ref('');
	const sort = ref<Sort>('name');
	// Only items of this type, within the filter; empty: every type.
	const type = ref('');
	// And only with this tag; empty: any.
	const tag = ref('');
	const errorText = useErrorText();
	const error = ref(false);
	// A failed folder or trash action.
	const actionError = ref('');
	// The error is a partial "empty trash": offer to reload.
	const partial = ref(false);
	const folderDialog = ref<{
		mode: 'new' | 'rename' | 'move';
		open: boolean;
		vaultId: string;
	}>({ mode: 'new', open: false, vaultId: '' });
	// `orgId` of a new vault; `vault` of a rename.
	const vaultDialog = ref<{
		mode: 'new' | 'rename';
		open: boolean;
		orgId?: string;
	}>({ mode: 'new', open: false });
	const collectionDialog = ref<{
		mode: 'new' | 'rename' | 'move' | 'delete';
		open: boolean;
		scope: DataScope;
		// Of a new one: the collection it goes into.
		parentId?: string;
	}>({ mode: 'new', open: false, scope: { kind: 'user' } });
	const shareOpen = ref(false);
	// Multi-selection of the list; none in the trash and "shared with me".
	const picked = ref<string[]>([]);
	const bulk = ref<InstanceType<typeof BulkBar>>();
	const selectable = computed(
		() => filter.value.kind !== 'trash' && filter.value.kind !== 'shared'
	);
	// The item in the editor: a new draft or the selected item.
	const editing = ref<DecryptedItem | null>(null);
	const editor = ref<InstanceType<typeof ItemEditor>>();
	// A new one is filled in in a dialog, over whatever is open.
	const creating = computed(() => editing.value?.revision === 0);
	const editorFooter = ref<HTMLElement | null>(null);
	const chooserOpen = ref(false);
	const data = useDataStore();

	// The first load is done (`data-loaded`): the sidebar's vault list, above
	// its links, no longer grows (e2e tests wait for it before clicking).
	const loaded = ref(false);
	async function load() {
		error.value = false;
		try {
			await items.load();
		} catch {
			error.value = true;
		} finally {
			loaded.value = true;
		}
		// Emergency access: the owner's wraps that are due go out, granted
		// vaults of others open (in their own area of the sidebar).
		void useEmergencyStore()
			.refresh()
			.catch(() => {});
	}
	// Coming back from Settings: the data is still here.
	onMounted(() => {
		if (!items.vaults.length) void load();
		else loaded.value = true;
	});

	const chosen = computed(() =>
		filter.value.kind === 'vault'
			? items.vaults.find(
					(v) => v.id === (filter.value as { value: string }).value
				)
			: undefined
	);
	// The open folder and its vault; without the folder once it is gone.
	const folderVault = computed(() => {
		const f = filter.value;
		return f.kind === 'folder'
			? items.vaults.find((v) => v.id === f.vaultId)
			: undefined;
	});
	const folder = computed(() => {
		const f = filter.value;
		return f.kind === 'folder'
			? folderVault.value?.folders.find((x) => x.id === f.value)
			: undefined;
	});
	// The picture or icon of the open vault, folder or collection.
	const headIcon = computed(
		() =>
			chosen.value?.icon ??
			itemIcon(folder.value ?? collection.value?.def ?? {})
	);
	// New items go to the chosen vault (or one of the chosen org) if it allows
	// writing.
	const target = computed(() => {
		const f = filter.value;
		return targetVault(
			items.vaults,
			f.kind === 'org'
				? items.vaults.find(
						(v) =>
							v.orgId === f.value && canWrite(items.vaults, v.id)
					)?.id
				: (chosen.value ?? folderVault.value)?.id
		);
	});
	// Only org vaults are managed here; the private vault stays as it is.
	// A suspended one only reads (409 WC-SUS).
	const managed = computed(() =>
		chosen.value?.orgId &&
		chosen.value.role === 'manage' &&
		!chosen.value.suspended
			? chosen.value
			: undefined
	);

	// The picture of a private vault can be changed, too.
	const editable = computed(
		() => chosen.value?.role === 'manage' && !chosen.value.suspended
	);

	// Its folders can be changed: write right and a tree that opened.
	const organizable = computed(() => {
		const v = chosen.value ?? folderVault.value;
		return v && !v.foldersUnreadable && canWrite(items.vaults, v.id)
			? v
			: undefined;
	});

	// Under the title: where it lies (a vault's org, a folder's vault and
	// parents, a collection's parents). Whether the vault only reads stands
	// beside it: a long path must not cut it off.
	const subheading = computed(() => {
		const f = filter.value;
		if (f.kind === 'collection')
			return pathOf(f.id, data.collectionNodes(f.scope))
				.slice(0, -1)
				.map((n) => n.name)
				.join(' › ');
		const v = chosen.value ?? folderVault.value;
		if (!v) return '';
		const place = [
			orgs.orgs.find((o) => o.id === v.orgId)?.name,
			...(folder.value
				? [
						v.name,
						...pathOf(folder.value.id, v.folders)
							.slice(0, -1)
							.map((n) => n.name),
					]
				: []),
		];
		return place.filter(Boolean).join(' › ');
	});
	const readOnly = computed(() => {
		const v = chosen.value ?? folderVault.value;
		return !!v && !canWrite(items.vaults, v.id);
	});

	const entries = computed(() =>
		visible(
			items.items.values(),
			items.metas,
			filter.value.kind === 'collection'
				? data.collectionNodes(filter.value.scope)
				: [],
			filter.value,
			query.value,
			sort.value,
			items.orgMetas,
			items.shared,
			items.vaults,
			type.value,
			tag.value
		)
	);
	// Searched or filtered on top of what the sidebar chose.
	const filtered = computed(
		() => !!(query.value.trim() || type.value || tag.value)
	);
	// Nothing in the open vault or folder at all, as opposed to no match.
	const blank = computed(
		() => !filtered.value && !!(chosen.value ?? folderVault.value)
	);
	// Only what the list shows counts as picked.
	const pickedVisible = computed(() => {
		const shown = new Set(entries.value.map((e) => e.id));
		return picked.value.filter((id) => shown.has(id));
	});
	// Dragged entries dropped onto a vault, folder or collection of the
	// sidebar.
	function dropped({ target, ids }: Extract<NavAction, { kind: 'drop' }>) {
		void bulk.value?.apply(
			target.kind === 'folder'
				? {
						kind: 'folder',
						vaultId: target.vaultId,
						folderId: target.id,
					}
				: target.kind === 'vault'
					? { kind: 'vault', vaultId: target.id }
					: { kind: 'collection', id: target.id, on: true },
			ids
		);
	}
	// A broken item has no title to filter on: it shows with all items (or
	// the trash, if it is there) only.
	const unreadable = computed(() => {
		const kind = filter.value.kind;
		if ((kind !== 'all' && kind !== 'trash') || filtered.value) return [];
		return [...items.unreadable]
			.filter(([, u]) => (u.deletedAt !== null) === (kind === 'trash'))
			.map(([id]) => id);
	});
	// Trashed items the user may delete for good.
	const purgeable = computed(() =>
		entries.value.some((e) => canWrite(items.vaults, e.vaultId))
	);
	const selected = computed(() => {
		const id = route.params.id;
		return typeof id === 'string' ? items.items.get(id) : undefined;
	});

	const sortMenu = computed<MenuEntry[]>(() => [
		{
			type: 'radio',
			name: 'sort',
			label: t('vault.sortBy'),
			value: sort.value,
			items: (
				[
					['name', 'sortName'],
					['modified', 'sortModified'],
					['created', 'sortCreated'],
					['lastUsed', 'sortLastUsed'],
				] as const
			).map(([value, key]) => ({
				value,
				label: t(`vault.${key}`),
				closeOnSelect: true,
			})),
		},
	]);
	// The types to filter by: the built-in ones, then the custom types of the
	// items, by template name.
	const types = computed(() => {
		const custom = new Map<string, { name: string; icon?: string }>();
		for (const e of items.items.values()) {
			const id = e.item.type;
			if (!id.startsWith('t:') || e.deletedAt) continue;
			const own = data.templateFor(id, e.vaultId);
			if (own || !custom.has(id))
				custom.set(id, own ?? { name: t('types.unknown') });
		}
		return new Map([
			...BUILTIN_TYPES.map(
				(id) =>
					[
						id,
						{ name: t(`templates.${id}.name`), icon: undefined },
					] as const
			),
			...[...custom].sort((a, b) => a[1].name.localeCompare(b[1].name)),
		]);
	});
	const tags = computed(() =>
		[...new Set([...items.metas.values()].flatMap((m) => m.tags))].sort(
			(a, b) => a.localeCompare(b)
		)
	);
	const choice = (on: boolean) => [
		'min-w-0 justify-start gap-2 px-2 font-normal',
		on ? 'bg-line font-semibold' : 'transition-colors hover:bg-line/60',
	];
	// What the open folder or collection offers (`level.…`): one below it, a
	// new name, another place and deleting it.
	const levelMenu = computed<MenuEntry[]>(() => {
		const f = filter.value;
		const sub =
			folder.value && organizable.value
				? 'organize.newSubfolder'
				: f.kind === 'collection' &&
					  collection.value &&
					  data.canEdit(f.scope)
					? 'collections.newSub'
					: '';
		return sub
			? [
					{ value: 'level.new', label: t(sub), icon: FolderPlus },
					{
						value: 'level.rename',
						label: t('organize.rename'),
						icon: Pencil,
					},
					{
						value: 'level.move',
						label: t('organize.move'),
						icon: FolderInput,
					},
				]
			: [];
	});
	// The list's other actions: those of the chosen vault, folder or
	// collection, and picking entries (the only way to the checkboxes without
	// a mouse or keyboard).
	const picking = ref(false);
	const moreMenu = computed<MenuEntry[]>(() => [
		...levelMenu.value,
		...(chosen.value && organizable.value
			? [
					{
						value: 'level.new',
						label: t('organize.createFolder'),
						icon: FolderPlus,
					},
				]
			: []),
		...(editable.value
			? [{ value: 'edit', label: t('vault.rename'), icon: Pencil }]
			: []),
		...(managed.value
			? [
					{
						value: 'share',
						label: t('vault.share.button'),
						icon: Users,
					},
				]
			: []),
		...(selectable.value && entries.value.length
			? [
					{
						value: 'pick',
						label: t(picking.value ? 'bulk.end' : 'bulk.start'),
						icon: ListChecks,
					},
				]
			: []),
		...(managed.value
			? [
					{ type: 'separator' as const },
					{
						value: 'delete',
						label: t('vault.deleteVault'),
						icon: Trash2,
						danger: true,
					},
				]
			: []),
		...(levelMenu.value.length
			? [
					{ type: 'separator' as const },
					{
						value: 'level.delete',
						label: t('organize.deleteConfirm'),
						icon: Trash2,
						danger: true,
					},
				]
			: []),
	]);
	function more(action: string) {
		if (action.startsWith('level.')) {
			const mode = action.slice(6) as LevelAction;
			const f = filter.value;
			if (f.kind === 'collection')
				collectionDialog.value = {
					mode,
					open: true,
					scope: f.scope,
					parentId: mode === 'new' ? f.id : undefined,
				};
			else if (organizable.value)
				void folderAction(mode, organizable.value.id);
		} else if (action === 'edit')
			vaultDialog.value = { mode: 'rename', open: true };
		else if (action === 'share') shareOpen.value = true;
		else if (action === 'delete') void deleteVault();
		else {
			picking.value = !picking.value;
			picked.value = [];
		}
	}

	// The list's search field: open on demand, closing it ends the search.
	const searching = ref(false);
	const searchRow = ref<HTMLElement>();
	async function toggleSearch() {
		searching.value = !searching.value;
		query.value = '';
		await nextTick();
		searchRow.value?.querySelector('input')?.focus();
	}

	// A new vault opens right away, with nothing left that narrows the list.
	function openVault(id: string) {
		searching.value = false;
		query.value = '';
		type.value = '';
		tag.value = '';
		filter.value = { kind: 'vault', value: id };
	}

	// Closes the editor unless it holds changes the user wants to keep.
	async function closeEditor() {
		if (!editing.value) return true;
		// Locked or signed out: the draft goes without a question.
		if (vault.status !== 'unlocked') {
			editing.value = null;
			return true;
		}
		if (!(await editor.value?.leave())) return false;
		editing.value = null;
		return true;
	}
	// Lock always wins: no decrypted draft stays behind, whatever the route does.
	watch(
		() => vault.status,
		(status) => {
			if (status !== 'unlocked') {
				editing.value = null;
				folderDialog.value.open = false;
				newPlace = undefined;
			}
		}
	);
	// Leaving the page or choosing another item ends the edit.
	onBeforeRouteLeave(closeEditor);
	onBeforeRouteUpdate(closeEditor);

	// The folder a new entry goes into once it is saved.
	let newPlace: { id: string; name: string; entryId: string } | undefined;
	async function startNew(type: string) {
		if (!(await closeEditor())) return;
		// Of the folder open now, not when the entry is saved.
		const into =
			folder.value && target.value === folderVault.value?.id
				? folder.value
				: undefined;
		try {
			editing.value = await items.create(type, target.value);
			newPlace = into && { ...into, entryId: editing.value.id };
		} catch {
			error.value = true;
		}
	}

	async function deleteVault() {
		if (!managed.value) return;
		actionError.value = '';
		const sure = await confirm({
			title: t('vault.deleteVaultTitle'),
			description: t('vault.deleteVaultBody', {
				name: managed.value.name,
			}),
			confirmLabel: t('organize.deleteConfirm'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		try {
			await items.deleteVault(managed.value.id);
			filter.value = { kind: 'all' };
		} catch (e) {
			actionError.value = errorText(e);
		}
	}

	async function saved(entry: DecryptedItem) {
		editing.value = null;
		const place = newPlace?.entryId === entry.id ? newPlace : undefined;
		newPlace = undefined;
		await router.push({ name: 'item', params: { id: entry.id } });
		if (!place) return;
		try {
			await items.placeItem(entry.id, place.id);
		} catch (e) {
			actionError.value = t('organize.placeFailed', {
				folder: place.name,
				reason: errorText(e),
			});
		}
	}

	// The collection of the filter, while it exists; one that went away
	// (deleted here or elsewhere) ends the filter.
	const collection = computed(() => {
		const f = filter.value;
		return f.kind === 'collection'
			? data.collections(f.scope).find((c) => c.id === f.id)
			: undefined;
	});
	watch(
		() => orgs.orgs,
		(now) => {
			const f = filter.value;
			if (f.kind === 'org' && !now.some((o) => o.id === f.value))
				filter.value = { kind: 'all' };
		}
	);
	watch(collection, (now) => {
		if (!now && filter.value.kind === 'collection')
			filter.value = { kind: 'all' };
	});

	// So does a folder's: its vault shows, as long as that is there.
	watch(
		() => filter.value.kind === 'folder' && !folder.value,
		(gone) => {
			if (gone)
				filter.value = folderVault.value
					? { kind: 'vault', value: folderVault.value.id }
					: { kind: 'all' };
		}
	);

	// The list's title: what the filter shows.
	const heading = computed(() => {
		const f = filter.value;
		switch (f.kind) {
			case 'all':
			case 'favorites':
			case 'shared':
			case 'trash':
				return t(
					`vault.filter${f.kind[0].toUpperCase()}${f.kind.slice(1)}`
				);
			case 'vault':
				return chosen.value?.name ?? '';
			case 'folder':
				return folder.value?.name ?? '';
			case 'collection':
				return collection.value?.def.name ?? '';
			case 'org':
				return orgs.orgs.find((o) => o.id === f.value)?.name ?? '';
		}
	});
	// Nothing in the vault yet (not while searching or after a failed load).
	const welcome = computed(
		() =>
			loaded.value &&
			!error.value &&
			filter.value.kind === 'all' &&
			!filtered.value &&
			!entries.value.length &&
			!unreadable.value.length
	);

	async function folderAction(action: LevelAction, vaultId: string) {
		actionError.value = '';
		partial.value = false;
		if (action !== 'delete') {
			folderDialog.value = { mode: action, open: true, vaultId };
			return;
		}
		const gone = folder.value;
		if (!gone || !folderVault.value) return;
		const n = subtree(gone.id, folderVault.value.folders).size - 1;
		const sure = await confirm({
			title: t('organize.deleteFolderTitle'),
			description: t(
				'organize.deleteFolderBody',
				{ name: gone.name, n },
				n
			),
			confirmLabel: t('organize.deleteConfirm'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		try {
			await items.changeFolders(vaultId, (list) => {
				const ids = subtree(gone.id, list);
				return list.filter((f) => !ids.has(f.id));
			});
		} catch (e) {
			actionError.value = errorText(e);
		}
	}

	async function emptyTrash() {
		actionError.value = '';
		partial.value = false;
		const sure = await confirm({
			title: t('organize.emptyTrashTitle'),
			description: t('organize.emptyTrashBody'),
			confirmLabel: t('organize.emptyTrash'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		try {
			const { total, failed } = await items.emptyTrash();
			if (failed) {
				actionError.value = t('organize.emptyTrashPartial', {
					failed,
					total,
				});
				partial.value = true;
			}
		} catch (e) {
			actionError.value = errorText(e);
		}
	}

	// Unreadable items: the server needs only id and revision.
	async function unreadableAction(action: 'trash' | 'purge', id: string) {
		actionError.value = '';
		if (action === 'purge') {
			const sure = await confirm({
				title: t('organize.purgeTitle'),
				description: t('organize.purgeBody'),
				confirmLabel: t('organize.purge'),
				cancelLabel: t('organize.cancel'),
				status: 'danger',
			});
			if (!sure) return;
		}
		try {
			await (action === 'purge' ? items.purge(id) : items.trash(id));
		} catch (e) {
			actionError.value = errorText(e);
		}
	}

	// The frame's actions, also those chosen on another page before the
	// vault opened.
	watch(
		() => nav.action,
		() => {
			const next = nav.take();
			if (!next) return;
			if (next.kind === 'newItem') chooserOpen.value = true;
			else if (next.kind === 'createVault')
				vaultDialog.value = {
					mode: 'new',
					open: true,
					orgId: next.orgId,
				};
			else if (next.kind === 'collection')
				collectionDialog.value = {
					mode: next.action,
					open: true,
					scope: next.scope,
				};
			else dropped(next);
		},
		{ immediate: true }
	);

	// Another filter starts without a selection or an old error.
	watch(filter, () => {
		picked.value = [];
		picking.value = false;
		actionError.value = '';
		partial.value = false;
	});

	// Copying counts as use. It goes into the meta, so the item keeps its revision.
	function used() {
		// Shared with me: no meta of mine on someone else's item.
		if (!selected.value || items.shared.has(selected.value.id)) return;
		void items
			.setMeta(selected.value.id, {
				lastUsedAt: new Date().toISOString(),
			})
			.catch(() => {});
	}
</script>

<template>
	<AppFrame flush>
		<Alert v-if="error" status="danger" class="m-4">
			{{ t('vault.loadFailed') }}
			<Button
				variant="secondary"
				size="sm"
				data-testid="load-retry"
				@click="load"
				>{{ t('vault.retry') }}</Button
			>
		</Alert>
		<Alert
			v-if="actionError"
			status="danger"
			class="m-4"
			data-testid="action-error"
		>
			{{ actionError }}
			<Button
				v-if="partial"
				variant="secondary"
				size="sm"
				data-testid="action-reload"
				@click="load"
				>{{ t('organize.reload') }}</Button
			>
		</Alert>
		<LockedVaults class="px-4 pt-4" />
		<MembershipRecovery class="mx-4 mt-4" />
		<WireCloudNotices v-if="items.wirecloud" />
		<div :data-loaded="loaded">
			<div
				class="grid min-w-0 lg:min-h-[calc(100dvh-3.5rem)] lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]"
			>
				<section
					class="flex min-w-0 flex-col gap-3 pb-3 lg:border-e lg:border-line"
				>
					<div
						class="flex min-h-[52px] items-center justify-between gap-2 ps-4 pe-2"
					>
						<OwnIcon
							v-if="headIcon"
							:icon="headIcon"
							class="size-6"
						/>
						<div class="min-w-0 flex-1">
							<div class="flex items-baseline gap-2">
								<h1
									class="truncate text-base font-semibold tracking-tight"
									:title="heading"
								>
									{{ heading }}
								</h1>
								<span class="font-mono text-xs text-muted">{{
									entries.length
								}}</span>
							</div>
							<p
								v-if="subheading || readOnly"
								class="flex gap-1 text-xs text-muted"
								data-testid="vault-info"
							>
								<span
									v-if="subheading"
									class="truncate"
									:title="subheading"
									>{{ subheading }}</span
								>
								<span v-if="readOnly" class="shrink-0"
									><template v-if="subheading">· </template
									>{{ t('vault.onlyRead') }}</span
								>
							</p>
						</div>
						<div class="flex shrink-0 items-center gap-1">
							<Tooltip :content="t('vault.search')">
								<IconButton
									:icon="Search"
									:label="t('vault.search')"
									variant="text"
									size="sm"
									data-testid="search-toggle"
									:aria-expanded="searching"
									@click="toggleSearch"
								/>
							</Tooltip>
							<Menu
								:items="sortMenu"
								placement="bottom-end"
								@value-change="
									(_, value) => (sort = value as Sort)
								"
							>
								<IconButton
									:icon="ArrowDownUp"
									:label="t('vault.sortBy')"
									:title="t('vault.sortBy')"
									variant="text"
									size="sm"
									data-testid="sort"
								/>
							</Menu>
							<Popover placement="bottom-end">
								<PopoverTrigger>
									<IconButton
										:icon="ListFilter"
										:label="t('vault.filterBy')"
										:title="t('vault.filterBy')"
										:variant="
											type || tag ? 'secondary' : 'text'
										"
										size="sm"
										data-testid="filter-type"
									/>
								</PopoverTrigger>
								<PopoverContent
									:title="t('vault.filterBy')"
									class="max-h-[70dvh] w-[38rem] overflow-y-auto"
								>
									<!-- One of each; the chosen one again: none. -->
									<div
										class="grid gap-4"
										:class="
											tags.length > 0 &&
											'sm:grid-cols-[2fr_1fr]'
										"
									>
										<section
											role="group"
											:aria-label="
												t('vault.sectionTypes')
											"
										>
											<h3
												class="mb-1 px-2 text-xs font-semibold text-muted"
											>
												{{ t('vault.sectionTypes') }}
											</h3>
											<div
												class="grid grid-cols-2 gap-0.5"
											>
												<Button
													v-for="[id, own] in types"
													:key="id"
													variant="text"
													size="sm"
													:leading-icon="
														typeIcon(id, own.icon)
													"
													:class="choice(type === id)"
													:aria-pressed="type === id"
													:title="own.name"
													data-testid="filter-type-option"
													@click="
														type =
															type === id
																? ''
																: id
													"
													><span class="truncate">{{
														own.name
													}}</span></Button
												>
											</div>
										</section>
										<section
											v-if="tags.length"
											role="group"
											:aria-label="t('vault.sectionTags')"
										>
											<h3
												class="mb-1 px-2 text-xs font-semibold text-muted"
											>
												{{ t('vault.sectionTags') }}
											</h3>
											<div class="grid gap-0.5">
												<Button
													v-for="name in tags"
													:key="name"
													variant="text"
													size="sm"
													:leading-icon="Tag"
													:class="
														choice(tag === name)
													"
													:aria-pressed="tag === name"
													:title="name"
													data-testid="filter-tag-option"
													@click="
														tag =
															tag === name
																? ''
																: name
													"
													><span class="truncate">{{
														name
													}}</span></Button
												>
											</div>
										</section>
									</div>
								</PopoverContent>
							</Popover>
							<Menu
								v-if="moreMenu.length"
								:items="moreMenu"
								placement="bottom-end"
								@select="more"
							>
								<IconButton
									:icon="Ellipsis"
									:label="t('organize.more')"
									:title="t('organize.more')"
									variant="text"
									size="sm"
									data-testid="list-more"
								/>
							</Menu>
						</div>
					</div>
					<div
						v-if="chosen"
						class="flex flex-col gap-2 px-4 empty:hidden"
					>
						<RotationStatus
							:id="chosen.id"
							kind="vault"
							:stale="chosen.keyStale"
							:rotating="!!chosen.rotating"
							show-error
						/>
						<Alert
							v-if="chosen.rotating"
							status="info"
							data-testid="vault-rotating"
							>{{ t('vault.rotatingNote') }}</Alert
						>
						<Alert
							v-if="chosen.keyStale"
							status="warn"
							data-testid="vault-stale"
							><strong>{{
								t('vault.rotationRecommended')
							}}</strong>
							{{ t('vault.rotationBody') }}</Alert
						>
					</div>
					<!-- While a rotation runs, the note above says why. -->
					<div
						v-if="chosen?.foldersUnreadable && !chosen.rotating"
						class="px-4"
					>
						<Alert status="warn" data-testid="folders-unreadable">{{
							t('errors.FOLDERS_UNREADABLE')
						}}</Alert>
					</div>
					<div v-if="type || tag" class="flex flex-wrap gap-2 px-4">
						<Button
							v-if="type"
							variant="secondary"
							size="sm"
							:trailing-icon="X"
							data-testid="filter-type-clear"
							:title="t('vault.filterClear')"
							@click="type = ''"
							>{{
								types.get(type)?.name ?? t('types.unknown')
							}}</Button
						>
						<Button
							v-if="tag"
							variant="secondary"
							size="sm"
							:leading-icon="Tag"
							:trailing-icon="X"
							data-testid="filter-tag-clear"
							:title="t('vault.filterClear')"
							@click="tag = ''"
							>{{ tag }}</Button
						>
					</div>
					<div v-if="searching" ref="searchRow" class="px-4">
						<Input
							v-model="query"
							type="search"
							:aria-label="t('vault.search')"
							:placeholder="t('vault.search')"
							@keydown.esc="toggleSearch"
						/>
					</div>
					<div
						v-if="
							filter.kind === 'trash' &&
							(purgeable || unreadable.length)
						"
						class="px-4"
					>
						<Button
							variant="secondary"
							:leading-icon="Trash2"
							data-testid="empty-trash"
							@click="emptyTrash"
							>{{ t('organize.emptyTrash') }}</Button
						>
					</div>
					<EmptyState
						v-if="!welcome && !entries.length && !unreadable.length"
						size="sm"
						:title="
							t(
								!blank
									? 'vault.empty'
									: folder
										? 'vault.folderEmptyTitle'
										: 'vault.vaultEmptyTitle'
							)
						"
						:heading-level="2"
					>
						<template v-if="blank && !readOnly" #actions>
							<div class="flex flex-wrap justify-center gap-2">
								<Button
									size="sm"
									:leading-icon="Plus"
									data-testid="empty-new-item"
									@click="chooserOpen = true"
									>{{ t('vault.addItem') }}</Button
								>
								<Button
									v-if="organizable"
									variant="secondary"
									size="sm"
									:leading-icon="FolderPlus"
									data-testid="empty-new-folder"
									@click="folderAction('new', organizable.id)"
									>{{ t('vault.addFolder') }}</Button
								>
							</div>
						</template>
					</EmptyState>
					<div
						v-if="selectable"
						:class="pickedVisible.length ? 'px-4' : 'sr-only'"
					>
						<BulkBar ref="bulk" :ids="pickedVisible" />
					</div>
					<ItemList
						:picked="selectable ? pickedVisible : undefined"
						:entries="entries"
						:unreadable="unreadable"
						:trashed="filter.kind === 'trash'"
						:selected="selected?.id"
						:origin="filter.kind === 'shared'"
						:picking="picking"
						:in-vault="!!(chosen ?? folderVault)"
						@update:picked="picked = $event"
						@trash="unreadableAction('trash', $event)"
						@purge="unreadableAction('purge', $event)"
					/>
				</section>
				<section
					class="flex min-w-0 flex-col"
					:class="{ 'p-4 lg:p-6': !editing || creating }"
				>
					<ItemEditor
						v-if="editing && !creating"
						ref="editor"
						:key="editing.id"
						:entry="editing"
						@saved="saved"
						@cancel="editing = null"
					/>
					<ItemDetail
						v-else-if="selected"
						:key="selected.id"
						:entry="selected"
						@copied="used"
						@edit="editing = selected"
					/>
					<EmptyState
						v-else-if="welcome"
						:title="t('vault.welcomeTitle')"
						:description="t('vault.welcomeBody')"
						:icon="Vault"
						:heading-level="2"
						class="m-auto max-w-xl max-lg:my-16"
						data-testid="vault-welcome"
					>
						<template #actions>
							<div class="flex flex-wrap justify-center gap-2">
								<Button as-child variant="secondary">
									<RouterLink
										:to="{ name: 'transfer' }"
										data-testid="welcome-import"
										>{{
											t('vault.welcomeImport')
										}}</RouterLink
									>
								</Button>
								<Button
									variant="primary"
									:disabled="!target"
									data-testid="welcome-new"
									@click="chooserOpen = true"
									>{{ t('vault.welcomeNew') }}</Button
								>
								<Button
									v-if="host.kind === 'web'"
									as-child
									variant="secondary"
								>
									<RouterLink
										:to="{ name: 'connect-extension' }"
										data-testid="welcome-extension"
										>{{
											t('vault.welcomeExtension')
										}}</RouterLink
									>
								</Button>
							</div>
						</template>
					</EmptyState>
					<p v-else class="text-muted">{{ t('vault.pickItem') }}</p>
				</section>
			</div>
		</div>
		<VaultDialog
			v-model:open="vaultDialog.open"
			:mode="vaultDialog.mode"
			:org-id="vaultDialog.orgId"
			:vault="chosen"
			@created="openVault"
		/>
		<!-- A click beside it does not close it: it holds what was typed. -->
		<Dialog
			:open="creating"
			:close-on-interact-outside="false"
			@update:open="$event || closeEditor()"
		>
			<DialogContent
				:title="t('editor.newItem')"
				size="xl"
				scroll-behavior="inside"
			>
				<ItemEditor
					v-if="editing && creating"
					ref="editor"
					:key="editing.id"
					:entry="editing"
					in-dialog
					:footer="editorFooter"
					@saved="saved"
					@cancel="editing = null"
				/>
				<template #footer>
					<div ref="editorFooter" class="w-full" />
				</template>
			</DialogContent>
		</Dialog>
		<TypeChooser
			v-model:open="chooserOpen"
			:vault-id="target"
			@choose="startNew"
		/>
		<ShareDialog
			v-if="managed"
			v-model:open="shareOpen"
			:vault-id="managed.id"
		/>
		<CollectionDialog
			v-model:open="collectionDialog.open"
			:mode="collectionDialog.mode"
			:scope="collectionDialog.scope"
			:collection="collection"
			:parent-id="collectionDialog.parentId"
		/>
		<FolderDialog
			v-model:open="folderDialog.open"
			:mode="folderDialog.mode"
			:folder="folder"
			:vault-id="folderDialog.vaultId"
		/>
	</AppFrame>
</template>
