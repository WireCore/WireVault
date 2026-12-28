<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import { pathOptions } from '@wirevault/client/lib/tree';
	import { useItemsStore, type Folder } from '@wirevault/client/stores/items';
	import { useErrorText } from '@wirevault/ui/errorText';

	const props = defineProps<{
		mode: 'new' | 'rename' | 'move';
		// The folder to rename or move.
		folder?: Folder;
		folders: Folder[];
	}>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();

	const name = ref('');
	const parent = ref('');
	const error = ref('');
	const busy = ref(false);

	// A folder never goes into itself or its own subfolders.
	const parents = computed(() =>
		pathOptions(props.folders, props.folder?.id)
	);
	const title = computed(() => t(`organize.${props.mode}Folder`));

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		name.value = props.mode === 'rename' ? (props.folder?.name ?? '') : '';
		parent.value =
			props.mode === 'move' ? (props.folder?.parentId ?? '') : '';
	});

	async function submit() {
		busy.value = true;
		error.value = '';
		try {
			const id = props.folder?.id ?? '';
			if (props.mode === 'new')
				await items.createFolder(
					name.value.trim(),
					parent.value || null
				);
			else if (props.mode === 'rename')
				await items.renameFolder(id, name.value.trim());
			else await items.moveFolder(id, parent.value || null);
			open.value = false;
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="title">
			<form class="flex flex-col gap-3" @submit.prevent="submit">
				<label v-if="mode !== 'move'" class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('organize.folderName')
					}}</span>
					<Input v-model="name" data-testid="folder-name" required />
				</label>
				<label v-if="mode !== 'rename'" class="flex flex-col gap-1">
					<span class="text-sm font-medium">{{
						t('organize.parentFolder')
					}}</span>
					<NativeSelect
						v-model="parent"
						data-testid="folder-parent"
						:items="parents"
						:placeholder="t('organize.topLevel')"
					/>
				</label>
				<Alert
					v-if="error"
					status="danger"
					data-testid="folder-error"
					>{{ error }}</Alert
				>
				<p class="text-sm text-muted">{{ t('organize.folderHint') }}</p>
				<button type="submit" class="hidden" />
			</form>
			<template #footer>
				<Button
					variant="secondary"
					data-testid="folder-cancel"
					@click="open = false"
					>{{ t('organize.cancel') }}</Button
				>
				<Button
					data-testid="folder-submit"
					:disabled="busy || (mode !== 'move' && !name.trim())"
					@click="submit"
					>{{
						t(
							mode === 'new'
								? 'organize.createFolder'
								: 'organize.folderSave'
						)
					}}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
