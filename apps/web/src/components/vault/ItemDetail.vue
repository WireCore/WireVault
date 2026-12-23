<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		NativeSelect,
		TagsInput,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import AttachmentList from './AttachmentList.vue';
	import CollectionAssign from './CollectionAssign.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import FieldView from './FieldView.vue';
	import HistoryDialog from './HistoryDialog.vue';
	import RotationStatus from './RotationStatus.vue';
	import ShareItemDialog from './ShareItemDialog.vue';
	import SharedOrigin from './SharedOrigin.vue';
	import WifiQr from './WifiQr.vue';
	import ItemFields from '@wirevault/ui/ItemFields.vue';
	import { useTypeLabels } from '@wirevault/ui/itemTypes';
	import { NO_META, canEditItem, folderOptions } from './model';

	const props = defineProps<{ entry: DecryptedItem }>();
	const emit = defineEmits<{ copied: []; edit: [] }>();
	const i18n = useI18n();
	const { t } = i18n;
	const items = useItemsStore();
	const health = useHealthStore();
	const errorText = useErrorText();

	const meta = computed(() => items.metas.get(props.entry.id) ?? NO_META);
	const folders = computed(() => folderOptions(items.folders));
	// A folder that was deleted counts as none.
	const folderId = computed(() =>
		items.folders.some((f) => f.id === meta.value.folderId)
			? (meta.value.folderId ?? '')
			: ''
	);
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
	// Data vault items never reach this list; the server checks it again.
	const canShare = computed(
		() =>
			!shared.value &&
			!props.entry.deletedAt &&
			vault.value?.role === 'manage' &&
			!vault.value.suspended
	);
	const error = ref('');
	const historyOpen = ref(false);
	const shareOpen = ref(false);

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

	const { typeName } = useTypeLabels(
		() => props.entry.item.type,
		() => props.entry.vaultId
	);
</script>

<template>
	<article data-testid="item-detail" class="flex flex-col gap-4 p-2">
		<header>
			<h2 class="text-xl font-semibold">
				{{ entry.item.title || t('vault.untitled') }}
			</h2>
			<p class="text-sm">{{ typeName }}</p>
			<div class="mt-2 flex flex-wrap gap-2">
				<template v-if="!entry.deletedAt">
					<Button
						v-if="writable"
						variant="secondary"
						data-testid="edit"
						@click="emit('edit')"
						>{{ t('editor.edit') }}</Button
					>
					<!-- Shared with me: the current version only (BAUPLAN 6.3). -->
					<Button
						v-if="!shared"
						variant="secondary"
						data-testid="history"
						@click="historyOpen = true"
						>{{ t('organize.history') }}</Button
					>
					<Button
						v-if="canShare"
						variant="secondary"
						data-testid="item-share"
						@click="shareOpen = true"
						>{{ t('itemShare.button') }}</Button
					>
					<Button
						v-if="writable && !shared"
						variant="secondary"
						data-testid="trash"
						@click="run(() => items.trash(entry.id))"
						>{{ t('organize.moveToTrash') }}</Button
					>
				</template>
				<template v-else-if="writable && !shared">
					<Button
						variant="secondary"
						data-testid="restore"
						@click="run(() => items.restore(entry.id))"
						>{{ t('organize.restore') }}</Button
					>
					<Button
						variant="secondary"
						data-testid="purge"
						@click="purge"
						>{{ t('organize.purge') }}</Button
					>
				</template>
			</div>
			<RotationStatus
				v-if="vault?.role === 'manage'"
				:id="entry.id"
				kind="item"
				:stale="items.staleItems.has(entry.id)"
				show-error
			/>
		</header>
		<SharedOrigin v-if="shared" :id="entry.id" />
		<Alert v-if="error" status="danger" data-testid="organize-error">{{
			error
		}}</Alert>
		<p v-if="entry.deletedAt">{{ t('organize.trashed') }}</p>
		<section v-else-if="!shared" class="flex flex-col gap-2">
			<div class="flex flex-wrap items-center gap-2">
				<NativeSelect
					data-testid="item-folder"
					:model-value="folderId"
					:items="folders"
					:placeholder="t('organize.noFolder')"
					:aria-label="t('organize.folder')"
					@update:model-value="
						(id: string) => setMeta({ folderId: id || null })
					"
				/>
				<Button
					variant="secondary"
					data-testid="item-favorite"
					:aria-pressed="meta.favorite"
					@click="setMeta({ favorite: !meta.favorite })"
					>{{ t('organize.favorite') }}</Button
				>
			</div>
			<TagsInput
				:model-value="meta.tags"
				:suggestions="allTags"
				open-on-focus
				:placeholder="t('organize.tagsPlaceholder')"
				:aria-label="t('organize.tags')"
				@update:model-value="(tags: string[]) => setMeta({ tags })"
			/>
			<CollectionAssign :entry="entry" />
		</section>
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
	</article>
</template>
