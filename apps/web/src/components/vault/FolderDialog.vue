<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Folder } from '@lucide/vue';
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
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import { useNavStore } from '../layout/nav';
	import IconPicker from './IconPicker.vue';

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

	// The folder since the dialog opened: `folder` goes with the filter once it
	// is deleted elsewhere. A new one keeps its id for a second try.
	const id = ref('');
	const name = ref('');
	const icon = ref<string | null>(null);
	// As the dialog opened: only a change is saved.
	let iconBefore: string | null = null;
	const parent = ref('');
	const error = ref('');
	const busy = ref(false);

	// A folder never goes into itself or its own subfolders.
	const folders = computed(
		() => items.vaults.find((v) => v.id === props.vaultId)?.folders ?? []
	);
	const parents = computed(() => pathOptions(folders.value, id.value));
	const title = computed(() => t(`organize.${props.mode}Folder`));

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		id.value = props.mode === 'new' ? uuidv7() : (props.folder?.id ?? '');
		name.value = props.mode === 'rename' ? (props.folder?.name ?? '') : '';
		iconBefore =
			props.mode === 'rename'
				? (itemIcon(props.folder ?? {}) ?? null)
				: null;
		icon.value = iconBefore;
		const at =
			props.mode === 'new' ? props.folder?.id : props.folder?.parentId;
		// An unknown parent counts as the top level.
		parent.value = folders.value.some((f) => f.id === at) ? at! : '';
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
			const { mode } = props;
			const own = id.value;
			const parentId = parent.value || null;
			const change = {
				...(mode !== 'move' && { name: name.value.trim() }),
				...(mode !== 'rename' && { parentId }),
			};
			// Without the key once the icon is gone, not with an empty one.
			const changed = <T extends Node>(f: T): T => {
				const next = { ...f, ...change };
				if (icon.value !== iconBefore) {
					if (icon.value) next.icon = icon.value;
					else delete next.icon;
				}
				return next;
			};
			await items.changeFolders(props.vaultId, (list) => {
				const has = (one: string) => list.some((f) => f.id === one);
				// Deleted elsewhere meanwhile: nothing to change any more.
				if (
					(mode !== 'new' && !has(own)) ||
					(mode !== 'rename' && parentId && !has(parentId))
				)
					throw new Error('ITEM_NOT_FOUND');
				// A new one is there if only the answer was lost.
				return has(own)
					? list.map((f) => (f.id === own ? changed(f) : f))
					: [
							...list,
							changed({ id: own, parentId, name: name.value }),
						];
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
				<div v-if="mode !== 'move'" class="flex items-end gap-4">
					<IconPicker
						v-model="icon"
						name="folder-icon"
						:fallback="Folder"
						small
						@unreadable="error = t('vault.iconUnreadable')"
					/>
					<label class="flex min-w-0 flex-1 flex-col gap-1">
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
				</div>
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
