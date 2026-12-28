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
	import { pathOf, pathOptions, type Node } from '@wirevault/client/lib/tree';
	import { uuidv7 } from '@wirevault/client/lib/uuid';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useNavStore } from '../layout/nav';

	const props = defineProps<{
		mode: 'new' | 'rename' | 'move';
		vaultId: string;
		// The open folder: to rename or move, or where a new one goes.
		folder?: Node;
	}>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useErrorText();
	const items = useItemsStore();
	const nav = useNavStore();

	const name = ref('');
	const parent = ref('');
	const error = ref('');
	const busy = ref(false);

	// A folder never goes into itself or its own subfolders.
	const folders = computed(
		() => items.vaults.find((v) => v.id === props.vaultId)?.folders ?? []
	);
	const parents = computed(() =>
		pathOptions(
			folders.value,
			props.mode === 'move' ? props.folder?.id : undefined
		)
	);
	const title = computed(() => t(`organize.${props.mode}Folder`));

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		name.value = props.mode === 'rename' ? (props.folder?.name ?? '') : '';
		parent.value =
			(props.mode === 'new'
				? props.folder?.id
				: props.folder?.parentId) ?? '';
	});

	// The codes of a tree the core refuses; their usual text is an entry's.
	const REFUSED: Record<string, string> = {
		ITEM_TOO_LARGE: 'organize.foldersTooLarge',
		ITEM_INVALID: 'organize.foldersInvalid',
	};

	async function submit() {
		busy.value = true;
		error.value = '';
		try {
			const id = props.mode === 'new' ? uuidv7() : props.folder!.id;
			const parentId = parent.value || null;
			const change =
				props.mode === 'rename'
					? { name: name.value.trim() }
					: { parentId };
			await items.changeFolders(props.vaultId, (list) => {
				if (props.mode === 'new')
					return [...list, { id, parentId, name: name.value.trim() }];
				// Deleted elsewhere meanwhile: nothing to change any more.
				if (!list.some((f) => f.id === id))
					throw new Error('ITEM_NOT_FOUND');
				return list.map((f) => (f.id === id ? { ...f, ...change } : f));
			});
			// Shown in the sidebar, wherever it lies now.
			nav.reveal('vaults', [props.vaultId]);
			nav.reveal(
				props.vaultId,
				pathOf(parent.value, folders.value).map((f) => f.id)
			);
			open.value = false;
		} catch (e) {
			const refused = REFUSED[(e as Error).message];
			error.value = refused ? t(refused) : errorText(e);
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
					<Input
						v-model="name"
						data-testid="folder-name"
						maxlength="200"
						required
					/>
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
