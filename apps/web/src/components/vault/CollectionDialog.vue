<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Library } from '@lucide/vue';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
		NativeSelect,
	} from '@wirecore/wirelayer-vue';
	import { pathOf, pathOptions, subtree } from '@wirevault/client/lib/tree';
	import { uuidv7 } from '@wirevault/client/lib/uuid';
	import {
		useDataStore,
		type CollectionDef,
		type DataEntry,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { itemIcon } from '@wirevault/client/lib/imageData';
	import { useNavStore } from '../layout/nav';
	import IconPicker from './IconPicker.vue';

	const props = defineProps<{
		mode: 'new' | 'rename' | 'move' | 'delete';
		scope: DataScope;
		// The collection to rename, move or delete.
		collection?: DataEntry<CollectionDef>;
		// Where a new one goes.
		parentId?: string;
	}>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useErrorText();
	const data = useDataStore();
	const nav = useNavStore();

	// The collection since the dialog opened: `collection` goes with the filter
	// once it is deleted elsewhere. A new one keeps its id for a second try.
	const id = ref('');
	const name = ref('');
	const icon = ref<string | null>(null);
	// As the dialog opened: only a change is saved.
	let iconBefore: string | null = null;
	const parent = ref('');
	const error = ref('');
	const busy = ref(false);

	const nodes = computed(() => data.collectionNodes(props.scope));
	// Never into itself or one below it.
	const parents = computed(() => pathOptions(nodes.value, id.value));
	const below = computed(() => subtree(id.value, nodes.value).size - 1);

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		id.value =
			props.mode === 'new' ? uuidv7() : (props.collection?.id ?? '');
		name.value =
			props.mode === 'new' ? '' : (props.collection?.def.name ?? '');
		iconBefore =
			props.mode === 'new'
				? null
				: (itemIcon(props.collection?.def ?? {}) ?? null);
		icon.value = iconBefore;
		const at =
			props.mode === 'new'
				? props.parentId
				: props.collection?.def.parentId;
		// An unknown parent counts as the top level.
		parent.value = nodes.value.some((n) => n.id === at) ? at! : '';
	});

	async function submit() {
		busy.value = true;
		error.value = '';
		try {
			const { mode, scope } = props;
			// As it is now: what this dialog does not change stays as others
			// left it. A new one is there if only the answer was lost.
			const live = data.collections(scope).find((c) => c.id === id.value);
			const parentId =
				(mode === 'rename' ? live?.def.parentId : parent.value) || null;
			if (
				(mode !== 'new' && !live) ||
				((mode === 'new' || mode === 'move') &&
					parentId &&
					!nodes.value.some((n) => n.id === parentId))
			)
				throw new Error('ITEM_NOT_FOUND');
			if (mode === 'delete') await data.deleteCollection(scope, id.value);
			else {
				await data.saveCollection(
					scope,
					live ? live.id : null,
					mode === 'move' ? live!.def.name : name.value.trim(),
					parentId,
					live ? undefined : id.value,
					icon.value === iconBefore ? undefined : icon.value
				);
				// Shown in the sidebar, wherever it lies now.
				nav.reveal(
					scope.kind === 'org' ? scope.orgId : 'user',
					pathOf(parentId ?? '', nodes.value).map((n) => n.id)
				);
			}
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
		<DialogContent :title="t(`collections.${mode}`)">
			<form class="flex flex-col gap-3" @submit.prevent="submit">
				<p v-if="mode === 'delete'">
					{{ t('collections.deleteBody', { name, n: below }, below) }}
				</p>
				<div
					v-if="mode === 'new' || mode === 'rename'"
					class="flex items-end gap-4"
				>
					<IconPicker
						v-model="icon"
						name="collection-icon"
						:fallback="Library"
						@unreadable="error = t('vault.iconUnreadable')"
					/>
					<label class="flex min-w-0 flex-1 flex-col gap-1">
						<span class="text-sm font-medium">{{
							t('collections.name')
						}}</span>
						<Input
							v-model="name"
							data-testid="collection-name"
							maxlength="100"
							required
						/>
					</label>
				</div>
				<label
					v-if="mode === 'move' || (mode === 'new' && parents.length)"
					class="flex flex-col gap-1"
				>
					<span class="text-sm font-medium">{{
						t('collections.parent')
					}}</span>
					<NativeSelect
						v-model="parent"
						data-testid="collection-parent"
						:items="parents"
						:placeholder="t('organize.topLevel')"
					/>
				</label>
				<Alert
					v-if="error"
					status="danger"
					data-testid="collection-error"
					>{{ error }}</Alert
				>
				<button type="submit" class="hidden" />
			</form>
			<template #footer>
				<Button
					variant="secondary"
					data-testid="collection-cancel"
					@click="open = false"
					>{{ t('organize.cancel') }}</Button
				>
				<Button
					data-testid="collection-submit"
					:color="mode === 'delete' ? 'danger' : undefined"
					:disabled="busy || !name.trim()"
					@click="submit"
					>{{
						mode === 'delete'
							? t('organize.deleteConfirm')
							: t('collections.save')
					}}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
