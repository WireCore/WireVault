<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		NativeSelect,
		TagsInput,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import type { ItemJs, SectionJs } from '@wirevault/core-wasm';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { useHealthStore } from '@wirevault/client/stores/health';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import CollectionAssign from './CollectionAssign.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import FieldView from './FieldView.vue';
	import HistoryDialog from './HistoryDialog.vue';
	import { plain, useTypeLabels } from '@wirevault/ui/itemTypes';
	import { NO_META, canWrite, folderOptions } from './model';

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
	const writable = computed(() =>
		canWrite(items.vaults, props.entry.vaultId)
	);
	const error = ref('');
	const historyOpen = ref(false);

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

	const { template, fieldLabel, sectionLabel, typeName } = useTypeLabels(
		() => props.entry.item.type,
		() => props.entry.vaultId
	);
	// The item as shown: brought up to its readable template (display only,
	// nothing is saved).
	const item = ref<ItemJs>(props.entry.item);
	let reconciling = 0;
	watch(
		[() => props.entry.item, template],
		async ([stored, def]) => {
			const mine = ++reconciling;
			item.value = stored;
			if (!def) return;
			const reconciled = await cryptoApi
				.reconcileItem(plain(stored), plain(def))
				.catch(() => stored);
			if (mine === reconciling) item.value = reconciled;
		},
		{ immediate: true }
	);
	// Only empty values of known text-like types stay out; unknown types
	// always show the notice and a boolean `false` shows as "No".
	const TEXT_LIKE = [
		'text',
		'concealed',
		'url',
		'email',
		'phone',
		'number',
		'multiline',
		'totp',
		'reference',
		'date',
		'monthYear',
		'select',
	];
	const shown = (s: SectionJs) =>
		s.fields.filter(
			(f) =>
				!TEXT_LIKE.includes(f.type) ||
				(f.value !== '' && f.value !== null && f.value !== undefined)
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
					<Button
						variant="secondary"
						data-testid="history"
						@click="historyOpen = true"
						>{{ t('organize.history') }}</Button
					>
					<Button
						v-if="writable"
						variant="secondary"
						data-testid="trash"
						@click="run(() => items.trash(entry.id))"
						>{{ t('organize.moveToTrash') }}</Button
					>
				</template>
				<template v-else-if="writable">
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
		</header>
		<Alert v-if="error" status="danger" data-testid="organize-error">{{
			error
		}}</Alert>
		<p v-if="entry.deletedAt">{{ t('organize.trashed') }}</p>
		<section v-else class="flex flex-col gap-2">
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
		<section
			v-for="section in item.sections"
			:key="section.id"
			class="flex flex-col gap-3"
		>
			<h3 v-if="sectionLabel(section)" class="font-semibold">
				{{ sectionLabel(section) }}
			</h3>
			<FieldView
				v-for="field in shown(section)"
				:key="field.id"
				:field="field"
				:label="fieldLabel(field)"
				:title="entry.item.title"
				:leak="health.notices.get(entry.id)?.get(field.id)"
				@copied="emit('copied')"
			/>
		</section>
		<HistoryDialog
			v-if="!entry.deletedAt"
			v-model:open="historyOpen"
			:entry="entry"
		/>
	</article>
</template>
