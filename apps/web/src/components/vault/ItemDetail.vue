<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import {
		Building2,
		ChevronRight,
		Ellipsis,
		Folder,
		History,
		Library,
		Lock,
		Pencil,
		Shapes,
		Star,
		Trash2,
		Undo2,
		Users,
		Vault,
	} from '@lucide/vue';
	import {
		Alert,
		Badge,
		Button,
		Dialog,
		DialogContent,
		Field,
		IconButton,
		Menu,
		NativeSelect,
		TagsInput,
		confirm,
		type MenuEntry,
	} from '@wirecore/wirelayer-vue';
	import { pathOf, pathOptions } from '@wirevault/client/lib/tree';
	import { canShare as canShareItem } from '@wirevault/client/lib/shareRules';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import { listTeamMembers } from '@wirevault/client/lib/teamApi';
	import { listItemGrants } from '@wirevault/client/lib/vaultApi';
	import { useDataStore } from '@wirevault/client/stores/data';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useAppHost } from '../../host';
	import { useNavStore } from '../layout/nav';
	import AttachmentList from './AttachmentList.vue';
	import CollectionAssign from './CollectionAssign.vue';
	import { useCollectionGroups } from './collectionGroups';
	import { useErrorText } from '@wirevault/ui/errorText';
	import FieldView from './FieldView.vue';
	import HistoryDialog from './HistoryDialog.vue';
	import ItemAvatar from './ItemAvatar.vue';
	import RotationStatus from './RotationStatus.vue';
	import ShareItemDialog from './ShareItemDialog.vue';
	import SharedOrigin from './SharedOrigin.vue';
	import WifiQr from './WifiQr.vue';
	import ItemFields from '@wirevault/ui/ItemFields.vue';
	import { BUILTIN_TYPES, useTypeLabels } from '@wirevault/ui/itemTypes';
	import { NO_META, canEditItem } from './model';

	const props = defineProps<{ entry: DecryptedItem }>();
	const emit = defineEmits<{ copied: []; edit: [] }>();
	const i18n = useI18n();
	const { t } = i18n;
	const items = useItemsStore();
	const health = useHealthStore();
	const errorText = useErrorText();

	const meta = computed(() => items.metas.get(props.entry.id) ?? NO_META);
	// Suggestions: the tags of all own items.
	const allTags = computed(() => [
		...new Set([...items.metas.values()].flatMap((m) => m.tags)),
	]);
	const writable = computed(() => canEditItem(items, props.entry));
	// Shared with me: no folder, tags, trash, history or sharing of my own
	// (only the vault's members have those).
	const shared = computed(() => items.shared.has(props.entry.id));
	const vault = computed(() =>
		items.vaults.find((v) => v.id === props.entry.vaultId)
	);
	// Only the folders of its vault, for those who may write there.
	const folders = computed(() =>
		writable.value ? pathOptions(vault.value?.folders ?? []) : []
	);
	const folderId = computed(() => items.placeOf(props.entry.id));
	// Data vault items never reach this list; the server checks it again.
	const canShare = computed(() => canShareItem(items, props.entry));
	const error = ref('');
	const collectionsOpen = ref(false);
	const historyOpen = ref(false);
	const shareOpen = ref(false);

	// How many people the entry itself is shared with, a team by its members;
	// null: unknown (offline, or a team whose members the user may not list).
	const people = ref<number | null>(null);
	async function countPeople(id: string) {
		const me = useSessionStore().user?.id;
		const seen = new Set<string>();
		const grants = await useVaultStore().withProof(() =>
			listItemGrants(id)
		);
		for (const g of grants) {
			if (g.granteeType !== 'team') seen.add(g.granteeId);
			else
				for (const m of await listTeamMembers(g.granteeId))
					if (m.userId !== me) seen.add(m.memberId);
		}
		return seen.size;
	}
	// Again once the dialog closes: it changes the shares.
	watch(
		() => [props.entry.id, canShare.value, shareOpen.value] as const,
		async ([id, can, open], old) => {
			if (id !== old?.[0]) people.value = null;
			if (!can || open) return;
			const n = await countPeople(id).catch(() => null);
			if (id === props.entry.id) people.value = n;
		},
		{ immediate: true }
	);
	const sharedWith = computed(() =>
		people.value === null
			? t('itemShare.button')
			: t('itemShare.people', { n: people.value }, people.value)
	);

	// Runs a change and shows its error, if any.
	async function run(action: () => Promise<unknown>) {
		error.value = '';
		try {
			await action();
		} catch (e) {
			error.value = errorText(e);
		}
	}
	const setMeta = (patch: Parameters<typeof items.setMeta>[1]) =>
		run(() => items.setMeta(props.entry.id, patch));
	const purge = async () => {
		const sure = await confirm({
			title: t('organize.purgeTitle'),
			description: t('organize.purgeBody'),
			confirmLabel: t('organize.purge'),
			cancelLabel: t('organize.cancel'),
			status: 'danger',
		});
		if (sure) await run(() => items.purge(props.entry.id));
	};

	// Where the entry's type is edited, or a built-in one is copied: the
	// settings or its org's page. None for those who may not change it there,
	// and for an own one on the desktop (no editor there).
	const data = useDataStore();
	const router = useRouter();
	const desktop = useAppHost().kind === 'desktop';
	const typePage = computed(() => {
		const { item, vaultId } = props.entry;
		const builtin = BUILTIN_TYPES.includes(item.type);
		if (shared.value || !(builtin || data.templateFor(item.type, vaultId)))
			return null;
		const id = item.type.slice(2);
		const orgId = vault.value?.orgId;
		const own = builtin
			? !orgId
			: data.templates({ kind: 'user' }).some((e) => e.id === id);
		const label = t(builtin ? 'types.copyType' : 'types.editType');
		const query = {
			tab: 'types',
			...(builtin ? { from: item.type } : { edit: id }),
		};
		if (own)
			return !desktop && data.canEdit({ kind: 'user' })
				? { label, to: { name: 'settings', query } }
				: null;
		return orgId && data.canEdit({ kind: 'org', orgId })
			? { label, to: { name: 'org', params: { orgId }, query } }
			: null;
	});

	const collectionGroups = useCollectionGroups(() => props.entry);
	const menu = computed<MenuEntry[]>(() => [
		...(canShare.value
			? [{ value: 'share', label: t('itemShare.button'), icon: Users }]
			: []),
		// Shared with me: the current version only.
		...(!shared.value
			? [
					{
						value: 'history',
						label: t('organize.history'),
						icon: History,
					},
				]
			: []),
		...(!shared.value && collectionGroups.value.length > 0
			? [
					{
						value: 'collections',
						label: t('collections.assign'),
						icon: Library,
					},
				]
			: []),
		...(typePage.value
			? [{ value: 'type', label: typePage.value.label, icon: Shapes }]
			: []),
		...(writable.value && !shared.value
			? [
					{
						value: 'trash',
						label: t('organize.moveToTrash'),
						icon: Trash2,
						danger: true,
					},
				]
			: []),
	]);
	function more(value: string) {
		if (value === 'share') shareOpen.value = true;
		else if (value === 'history') historyOpen.value = true;
		else if (value === 'collections') collectionsOpen.value = true;
		else if (value === 'type') void router.push(typePage.value!.to);
		else if (value === 'trash') void run(() => items.trash(props.entry.id));
	}

	const { typeName } = useTypeLabels(
		() => props.entry.item.type,
		() => props.entry.vaultId
	);
	// Where the entry lies: its org, vault and folders, each opens in the list.
	const nav = useNavStore();
	const orgs = useOrgsStore();
	const path = computed(() => {
		const v = vault.value;
		const org = v && orgs.orgs.find((o) => o.id === v.orgId);
		return [
			...(org
				? [
						{
							name: org.name,
							icon: Building2,
							filter: { kind: 'org' as const, value: org.id },
						},
					]
				: []),
			...(v
				? [
						{
							name: v.name,
							icon: v.orgId ? Vault : Lock,
							filter: { kind: 'vault' as const, value: v.id },
						},
						...pathOf(folderId.value ?? '', v.folders).map((f) => ({
							name: f.name,
							icon: Folder,
							filter: {
								kind: 'folder' as const,
								vaultId: v.id,
								value: f.id,
							},
						})),
					]
				: []),
		];
	});
</script>

<template>
	<article data-testid="item-detail" class="flex flex-col gap-4">
		<div
			v-if="path.length"
			class="-mt-1 flex flex-wrap items-center justify-between gap-x-3"
		>
			<nav
				:aria-label="t('vault.location')"
				class="-ms-2 flex min-w-0 flex-wrap items-center text-muted"
				data-testid="item-path"
			>
				<span
					v-for="(place, i) in path"
					:key="place.filter.value"
					class="flex max-w-full min-w-0 items-center"
				>
					<Button
						variant="text"
						size="xs"
						:leading-icon="place.icon"
						class="min-w-0 shrink font-normal text-muted"
						:title="place.name"
						@click="nav.filter = place.filter"
						><span class="truncate">{{ place.name }}</span></Button
					>
					<!-- After the name: a wrapped line starts at the edge. -->
					<ChevronRight
						v-if="i < path.length - 1"
						class="size-3.5 shrink-0"
						aria-hidden="true"
					/>
				</span>
			</nav>
			<Button
				v-if="canShare"
				variant="text"
				size="xs"
				:leading-icon="Users"
				class="font-normal text-muted"
				data-testid="item-share"
				:title="sharedWith"
				:aria-label="sharedWith"
				@click="shareOpen = true"
				><span v-if="people !== null" class="tabular-nums">{{
					people
				}}</span></Button
			>
		</div>
		<header class="flex flex-wrap items-center gap-3">
			<ItemAvatar
				:type="entry.item.type"
				:title="entry.item.title"
				:icon="itemIcon(entry.item)"
				size="lg"
			/>
			<div class="min-w-0 grow">
				<h2
					class="truncate text-xl font-semibold tracking-tight"
					:title="entry.item.title"
				>
					{{ entry.item.title || t('vault.untitled') }}
				</h2>
				<p class="truncate text-sm text-muted" :title="typeName">
					{{ typeName }}
				</p>
			</div>
			<Badge v-if="!writable && !entry.deletedAt" variant="soft">{{
				t('vault.onlyRead')
			}}</Badge>
			<div class="flex flex-wrap items-center gap-1">
				<template v-if="!entry.deletedAt">
					<IconButton
						v-if="!shared"
						variant="text"
						:icon="Star"
						:icon-props="
							meta.favorite ? { fill: 'currentColor' } : {}
						"
						:label="t('organize.favorite')"
						data-testid="item-favorite"
						:aria-pressed="meta.favorite"
						@click="setMeta({ favorite: !meta.favorite })"
					/>
					<IconButton
						v-if="writable"
						variant="text"
						:icon="Pencil"
						:label="t('editor.edit')"
						:title="t('editor.edit')"
						data-testid="edit"
						@click="emit('edit')"
					/>
					<Menu
						v-if="menu.length"
						:items="menu"
						placement="bottom-end"
						@select="more"
					>
						<IconButton
							variant="text"
							:icon="Ellipsis"
							:label="t('organize.more')"
							data-testid="item-more"
						/>
					</Menu>
				</template>
				<template v-else-if="writable && !shared">
					<Button
						variant="secondary"
						:leading-icon="Undo2"
						data-testid="restore"
						@click="run(() => items.restore(entry.id))"
						>{{ t('organize.restore') }}</Button
					>
					<Button
						variant="danger"
						:leading-icon="Trash2"
						data-testid="purge"
						@click="purge"
						>{{ t('organize.purge') }}</Button
					>
				</template>
			</div>
		</header>
		<RotationStatus
			v-if="vault?.role === 'manage'"
			:id="entry.id"
			kind="item"
			:stale="items.staleItems.has(entry.id)"
			show-error
		/>
		<SharedOrigin v-if="shared" :id="entry.id" />
		<Alert v-if="error" status="danger" data-testid="organize-error">{{
			error
		}}</Alert>
		<Alert v-if="entry.deletedAt" status="info"
			><strong>{{ t('organize.trashedTitle') }}</strong>
			{{ t('organize.trashed') }}</Alert
		>
		<Alert v-else-if="vault?.role === 'read' && !shared" status="info"
			><strong>{{ t('vault.readOnlyTitle') }}</strong>
			{{ t('vault.readOnlyBody') }}</Alert
		>
		<ItemFields :entry="entry">
			<template #field="{ field, label }">
				<FieldView
					:field="field"
					:label="label"
					:title="entry.item.title"
					:leak="health.notices.get(entry.id)?.get(field.id)"
					@copied="emit('copied')"
				/>
			</template>
		</ItemFields>
		<WifiQr v-if="entry.item.type === 'wifi'" :item="entry.item" />
		<AttachmentList
			:entry="entry"
			:writable="writable && !entry.deletedAt"
		/>
		<section v-if="!entry.deletedAt && !shared" class="flex flex-col gap-4">
			<Field
				v-if="folders.length"
				:label="t('organize.folder')"
				class="max-w-64"
			>
				<NativeSelect
					data-testid="item-folder"
					:model-value="folderId ?? ''"
					:items="folders"
					:placeholder="t('organize.noFolder')"
					@update:model-value="
						(id: string) =>
							run(() => items.placeItem(entry.id, id || null))
					"
				/>
			</Field>
			<Field :label="t('organize.tags')">
				<TagsInput
					:model-value="meta.tags"
					:suggestions="allTags"
					open-on-focus
					:placeholder="t('organize.tagsPlaceholder')"
					@update:model-value="(tags: string[]) => setMeta({ tags })"
				/>
			</Field>
		</section>
		<HistoryDialog
			v-if="!entry.deletedAt"
			v-model:open="historyOpen"
			:entry="entry"
		/>
		<ShareItemDialog
			v-if="canShare"
			v-model:open="shareOpen"
			:entry="entry"
		/>
		<Dialog v-model:open="collectionsOpen">
			<DialogContent
				:title="
					t('collections.assignTitle', {
						title: entry.item.title || t('vault.untitled'),
					})
				"
			>
				<CollectionAssign :entry="entry" />
				<p class="mt-3 text-sm text-muted">
					{{ t('collections.assignHint') }}
				</p>
			</DialogContent>
		</Dialog>
	</article>
</template>
