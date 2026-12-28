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
	import { pathOf, pathOptions, subtree } from '@wirevault/client/lib/tree';
	import {
		useDataStore,
		type CollectionDef,
		type DataEntry,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useNavStore } from '../layout/nav';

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

	const name = ref('');
	const parent = ref('');
	const error = ref('');
	const busy = ref(false);

	const nodes = computed(() => data.collectionNodes(props.scope));
	// Never into itself or one below it.
	const parents = computed(() =>
		pathOptions(
			nodes.value,
			props.mode === 'move' ? props.collection?.id : undefined
		)
	);
	const below = computed(() =>
		props.collection
			? subtree(props.collection.id, nodes.value).size - 1
			: 0
	);

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		name.value =
			props.mode === 'new' ? '' : (props.collection?.def.name ?? '');
		// A renamed one stays where it is.
		parent.value =
			(props.mode === 'new'
				? props.parentId
				: props.collection?.def.parentId) ?? '';
	});

	async function submit() {
		busy.value = true;
		error.value = '';
		try {
			if (props.mode === 'delete')
				await data.deleteCollection(
					props.scope,
					props.collection?.id ?? ''
				);
			else {
				await data.saveCollection(
					props.scope,
					props.mode === 'new' ? null : (props.collection?.id ?? ''),
					name.value.trim(),
					parent.value || null
				);
				// Shown in the sidebar, wherever it lies now.
				nav.reveal(
					props.scope.kind === 'org' ? props.scope.orgId : 'user',
					pathOf(parent.value, nodes.value).map((n) => n.id)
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
				<label
					v-if="mode === 'new' || mode === 'rename'"
					class="flex flex-col gap-1"
				>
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
