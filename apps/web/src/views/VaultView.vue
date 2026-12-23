<script setup lang="ts">
	import { computed, inject, onMounted, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		onBeforeRouteLeave,
		onBeforeRouteUpdate,
		useRoute,
		useRouter,
	} from 'vue-router';
	import {
		Alert,
		AppShell,
		Button,
		Input,
		NativeSelect,
		confirm,
	} from '@wirecore/wirelayer-vue';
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
	import VaultDialog from '../components/vault/VaultDialog.vue';
	import WireCloudNotices from '../components/vault/WireCloudNotices.vue';
	import Sidebar from '../components/vault/Sidebar.vue';
	import { appHostKey, createWebHost } from '../host';
	import {
		canWrite,
		targetVault,
		visible,
		type Filter,
		type Sort,
	} from '../components/vault/model';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useTypeChoices } from '@wirevault/ui/itemTypes';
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
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useVaultStore } from '@wirevault/client/stores/vault';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	const session = useSessionStore();
	const vault = useVaultStore();

	const filter = ref<Filter>({ kind: 'all' });
	const query = ref('');
	const sort = ref<Sort>('name');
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
	const navOpen = ref(false);
	// Multi-selection of the list; none in the trash and "shared with me".
	const picked = ref<string[]>([]);
	const bulk = ref<InstanceType<typeof BulkBar>>();
	const selectable = computed(
		() => filter.value.kind !== 'trash' && filter.value.kind !== 'shared'
	);
	// The item in the editor: a new draft or the selected item.
	const editing = ref<DecryptedItem | null>(null);
	const editor = ref<InstanceType<typeof ItemEditor>>();
	const newType = ref('');
	const choices = useTypeChoices();
	const typeItems = computed(() => choices(target.value));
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
	// New items go to the chosen vault if it allows writing.
	const target = computed(() => targetVault(items.vaults, chosen.value?.id));
	// Only org vaults are managed here; the private vault stays as it is.
	// A suspended one only reads (409 WC-SUS).
	const managed = computed(() =>
		chosen.value?.orgId &&
		chosen.value.role === 'manage' &&
		!chosen.value.suspended
			? chosen.value
			: undefined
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
			items.shared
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
		if ((kind !== 'all' && kind !== 'trash') || query.value.trim())
			return [];
		return [...items.unreadable]
			.filter(([, u]) => (u.deletedAt !== null) === (kind === 'trash'))
			.map(([id]) => id);
	});
	// Trashed items the user may delete for good.
	const purgeable = computed(() =>
		entries.value.some((e) => canWrite(items.vaults, e.vaultId))
	);
	// Custom types of the items in the list, by template name.
	const customTypes = computed(() => {
		const found = new Map<string, string>();
		for (const e of items.items.values()) {
			const type = e.item.type;
			if (!type.startsWith('t:') || e.deletedAt) continue;
			const name = data.templateFor(type, e.vaultId)?.name;
			if (name || !found.has(type))
				found.set(type, name ?? t('types.unknown'));
		}
		return [...found]
			.map(([value, label]) => ({ value, label }))
			.sort((a, b) => a.label.localeCompare(b.label));
	});
	const tags = computed(() =>
		[...new Set([...items.metas.values()].flatMap((m) => m.tags))].sort()
	);
	const selected = computed(() => {
		const id = route.params.id;
		return typeof id === 'string' ? items.items.get(id) : undefined;
	});

	const sortItems = computed(() =>
		(
			[
				['name', 'sortName'],
				['modified', 'sortModified'],
				['created', 'sortCreated'],
				['lastUsed', 'sortLastUsed'],
			] as const
		).map(([value, key]) => ({ value, label: t(`vault.${key}`) }))
	);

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
		newType.value = '';
		if (!type) return;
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

	function choose(next: Filter) {
		filter.value = next;
		picked.value = [];
		actionError.value = '';
		partial.value = false;
		navOpen.value = false;
	}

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

	const host = inject(appHostKey, () => createWebHost(router), true);
	const signOut = () => host.signOut();
</script>

<template>
	<AppShell v-model:navbar-open="navOpen" :navbar-label="t('vault.navLabel')">
		<template #header>
			<div
				class="flex w-full items-center justify-between gap-2 px-4 py-2"
			>
				<span class="font-semibold">{{ t('app.name') }}</span>
				<!-- The desktop app knows the account's id only. -->
				<span v-if="session.user?.email" class="text-sm">{{
					t('home.signedInAs', { email: session.user.email })
				}}</span>
				<div class="flex gap-2">
					<Button variant="secondary" @click="vault.lock()">{{
						t('vault.lock')
					}}</Button>
					<Button variant="secondary" @click="signOut">{{
						t(host.signOutLabel ?? 'home.signOut')
					}}</Button>
				</div>
			</div>
		</template>
		<template #navbar>
			<Sidebar
				:filter="filter"
				:folders="items.folders"
				:tags="tags"
				:custom-types="customTypes"
				:admin="
					session.user?.instanceRole === 'admin' && !session.wirecloud
				"
				:vaults="items.vaults"
				:orgs="orgs.orgs.filter((o) => !orgs.locked.includes(o.id))"
				@select="choose"
				@drop="dropped"
				@folder="folderAction"
				@create-vault="
					vaultDialog = { mode: 'new', open: true, orgId: $event }
				"
				@collection="
					(mode, scope) =>
						(collectionDialog = { mode, open: true, scope })
				"
			/>
		</template>

		<Alert v-if="error" status="danger">
			{{ t('vault.loadFailed') }}
			<Button
				variant="secondary"
				size="sm"
				data-testid="load-retry"
				@click="load"
				>{{ t('vault.retry') }}</Button
			>
		</Alert>
		<Alert v-if="actionError" status="danger" data-testid="action-error">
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
		<WireCloudNotices v-if="items.wirecloud" class="px-4 pt-4" />
		<div
			class="grid gap-4 p-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
			:data-loaded="loaded"
		>
			<section class="flex flex-col gap-3">
				<div
					v-if="chosen"
					data-testid="vault-bar"
					class="flex flex-col gap-2"
				>
					<div class="flex flex-wrap items-center gap-2">
						<h2 class="font-semibold">{{ chosen.name }}</h2>
						<span class="text-sm"
							>({{
								t(`vault.roles.${chosen.role as 'read'}`)
							}})</span
						>
						<template v-if="managed">
							<Button
								variant="secondary"
								size="sm"
								data-testid="vault-share"
								@click="shareOpen = true"
								>{{ t('vault.share.button') }}</Button
							>
							<Button
								variant="secondary"
								size="sm"
								data-testid="vault-rename"
								@click="
									vaultDialog = { mode: 'rename', open: true }
								"
								>{{ t('vault.rename') }}</Button
							>
							<Button
								variant="secondary"
								size="sm"
								data-testid="vault-delete"
								@click="deleteVault"
								>{{ t('organize.deleteConfirm') }}</Button
							>
						</template>
					</div>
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
						><strong>{{ t('vault.rotationRecommended') }}</strong>
						{{ t('vault.rotationBody') }}</Alert
					>
				</div>
				<div class="flex gap-2">
					<Input
						v-model="query"
						type="search"
						:aria-label="t('vault.search')"
						:placeholder="t('vault.search')"
						class="grow"
					/>
					<NativeSelect
						v-model="newType"
						data-testid="new-item"
						:disabled="!target"
						:items="typeItems"
						:placeholder="t('editor.newItem')"
						:aria-label="t('editor.newItemType')"
						@update:model-value="startNew"
					/>
					<NativeSelect
						v-model="sort"
						data-testid="sort"
						:items="sortItems"
						:aria-label="t('vault.sortBy')"
					/>
				</div>
				<Button
					v-if="
						filter.kind === 'trash' &&
						(purgeable || unreadable.length)
					"
					variant="secondary"
					data-testid="empty-trash"
					@click="emptyTrash"
					>{{ t('organize.emptyTrash') }}</Button
				>
				<p v-if="!entries.length && !unreadable.length">
					{{ t('vault.empty') }}
				</p>
				<BulkBar v-if="selectable" ref="bulk" :ids="pickedVisible" />
				<ItemList
					:picked="selectable ? pickedVisible : undefined"
					:entries="entries"
					:unreadable="unreadable"
					:trashed="filter.kind === 'trash'"
					:selected="selected?.id"
					:origin="filter.kind === 'shared'"
					@update:picked="picked = $event"
					@trash="unreadableAction('trash', $event)"
					@purge="unreadableAction('purge', $event)"
				/>
			</section>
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
			<p v-else>{{ t('vault.pickItem') }}</p>
		</div>
		<VaultDialog
			v-model:open="vaultDialog.open"
			:mode="vaultDialog.mode"
			:org-id="vaultDialog.orgId"
			:vault="chosen"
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
	</AppShell>
</template>
