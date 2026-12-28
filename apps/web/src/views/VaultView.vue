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
		ListChecks,
		ListFilter,
		Pencil,
		Search,
		Trash2,
		Users,
		Vault,
		X,
	} from '@lucide/vue';
	import {
		Alert,
		Button,
		EmptyState,
		IconButton,
		Input,
		Menu,
		Tooltip,
		confirm,
		type MenuEntry,
	} from '@wirecore/wirelayer-vue';
	import AppFrame from '../components/layout/AppFrame.vue';
	import { useNavStore } from '../components/layout/nav';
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
	const errorText = useErrorText();
	const error = ref(false);
	// A failed folder or trash action.
	const actionError = ref('');
	// The error is a partial "empty trash": offer to reload.
	const partial = ref(false);
	const folderDialog = ref<{
		mode: 'new' | 'rename' | 'move';
		open: boolean;
	}>({ mode: 'new', open: false });
	// `orgId` of a new vault; `vault` of a rename.
	const vaultDialog = ref<{
		mode: 'new' | 'rename';
		open: boolean;
		orgId?: string;
	}>({ mode: 'new', open: false });
	const collectionDialog = ref<{
		mode: 'new' | 'rename' | 'delete';
		open: boolean;
		scope: DataScope;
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
				: chosen.value?.id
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

	// Under the title: the vault's org, and whether it only reads.
	const subheading = computed(() =>
		chosen.value
			? [
					orgs.orgs.find((o) => o.id === chosen.value?.orgId)?.name,
					canWrite(items.vaults, chosen.value.id)
						? ''
						: t('vault.onlyRead'),
				]
					.filter(Boolean)
					.join(' · ')
			: ''
	);

	const entries = computed(() =>
		visible(
			items.items.values(),
			items.metas,
			items.folders,
			filter.value,
			query.value,
			sort.value,
			items.orgMetas,
			items.shared,
			items.vaults,
			type.value
		)
	);
	// Only what the list shows counts as picked.
	const pickedVisible = computed(() => {
		const shown = new Set(entries.value.map((e) => e.id));
		return picked.value.filter((id) => shown.has(id));
	});
	// Dragged entries dropped onto a folder or vault of the sidebar.
	function dropped(
		target: { kind: 'folder' | 'vault'; id: string },
		ids: string[]
	) {
		void bulk.value?.apply(
			target.kind === 'folder'
				? { kind: 'folder', folderId: target.id }
				: { kind: 'vault', vaultId: target.id },
			ids
		);
	}
	// A broken item has no title to filter on: it shows with all items (or
	// the trash, if it is there) only.
	const unreadable = computed(() => {
		const kind = filter.value.kind;
		if (
			(kind !== 'all' && kind !== 'trash') ||
			query.value.trim() ||
			type.value
		)
			return [];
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
	const typeNames = computed(() => {
		const custom = new Map<string, string>();
		for (const e of items.items.values()) {
			const id = e.item.type;
			if (!id.startsWith('t:') || e.deletedAt) continue;
			const name = data.templateFor(id, e.vaultId)?.name;
			if (name || !custom.has(id))
				custom.set(id, name ?? t('types.unknown'));
		}
		return new Map([
			...BUILTIN_TYPES.map(
				(id) => [id, t(`templates.${id}.name`)] as const
			),
			...[...custom].sort((a, b) => a[1].localeCompare(b[1])),
		]);
	});
	const typeMenu = computed<MenuEntry[]>(() => [
		{
			type: 'radio',
			name: 'type',
			label: t('vault.filterType'),
			value: type.value,
			items: [['', t('vault.allTypes')], ...typeNames.value].map(
				([value, label]) => ({ value, label, closeOnSelect: true })
			),
		},
	]);
	// The list's other actions: those of the chosen vault, and picking entries
	// (the only way to the checkboxes without a mouse or keyboard).
	const picking = ref(false);
	const moreMenu = computed<MenuEntry[]>(() => [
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
	]);
	function more(action: string) {
		if (action === 'edit')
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
			}
		}
	);
	// Leaving the page or choosing another item ends the edit.
	onBeforeRouteLeave(closeEditor);
	onBeforeRouteUpdate(closeEditor);

	async function startNew(type: string) {
		if (!(await closeEditor())) return;
		try {
			editing.value = await items.create(type, target.value);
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
		await router.push({ name: 'item', params: { id: entry.id } });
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

	const folder = computed(() =>
		filter.value.kind === 'folder'
			? items.folders.find(
					(f) => f.id === (filter.value as { value: string }).value
				)
			: undefined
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
			default:
				return f.value;
		}
	});
	// Nothing in the vault yet (not while searching or after a failed load).
	const welcome = computed(
		() =>
			loaded.value &&
			!error.value &&
			filter.value.kind === 'all' &&
			!query.value.trim() &&
			!type.value &&
			!entries.value.length &&
			!unreadable.value.length &&
			!editing.value
	);

	async function folderAction(action: 'new' | 'rename' | 'move' | 'delete') {
		actionError.value = '';
		partial.value = false;
		if (action !== 'delete') {
			folderDialog.value = { mode: action, open: true };
			return;
		}
		if (!folder.value) return;
		const sure = await confirm({
			title: t('organize.deleteFolderTitle'),
			description: t('organize.deleteFolderBody'),
			confirmLabel: t('organize.deleteConfirm'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		try {
			await items.deleteFolder(folder.value.id);
			filter.value = { kind: 'all' };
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
			else if (next.kind === 'folder') void folderAction(next.action);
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
			else dropped(next.target, next.ids);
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
						<img
							v-if="chosen?.icon"
							:src="chosen.icon"
							alt=""
							class="size-6 shrink-0 rounded-md object-cover"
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
								v-if="subheading"
								class="truncate text-xs text-muted"
								:title="subheading"
								data-testid="vault-info"
							>
								{{ subheading }}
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
							<Menu
								:items="typeMenu"
								placement="bottom-end"
								@value-change="
									(_, value) => (type = value as string)
								"
							>
								<IconButton
									:icon="ListFilter"
									:label="t('vault.filterType')"
									:title="t('vault.filterType')"
									:variant="type ? 'secondary' : 'text'"
									size="sm"
									data-testid="filter-type"
								/>
							</Menu>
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
					<div v-if="type" class="px-4">
						<Button
							variant="secondary"
							size="sm"
							:trailing-icon="X"
							data-testid="filter-type-clear"
							:title="t('vault.allTypes')"
							@click="type = ''"
							>{{
								typeNames.get(type) ?? t('types.unknown')
							}}</Button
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
							folder && !query.trim()
								? t('vault.folderEmptyTitle')
								: t('vault.empty')
						"
						:description="
							folder && !query.trim()
								? t('vault.folderEmptyBody')
								: undefined
						"
						:heading-level="2"
					>
						<template v-if="folder && !query.trim()" #actions>
							<Button
								variant="secondary"
								size="sm"
								data-testid="show-all"
								@click="filter = { kind: 'all' }"
								>{{ t('vault.showAll') }}</Button
							>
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
						:in-vault="!!chosen"
						@update:picked="picked = $event"
						@trash="unreadableAction('trash', $event)"
						@purge="unreadableAction('purge', $event)"
					/>
				</section>
				<section
					class="flex min-w-0 flex-col"
					:class="{ 'p-4 lg:p-6': !editing }"
				>
					<ItemEditor
						v-if="editing"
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
		/>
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
		/>
		<FolderDialog
			v-model:open="folderDialog.open"
			:mode="folderDialog.mode"
			:folder="folder"
			:folders="items.folders"
		/>
	</AppFrame>
</template>
