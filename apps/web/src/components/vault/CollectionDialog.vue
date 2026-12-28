<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Dialog,
		DialogContent,
		Input,
	} from '@wirecore/wirelayer-vue';
	import {
		useDataStore,
		type CollectionDef,
		type DataEntry,
		type DataScope,
	} from '@wirevault/client/stores/data';
	import { useErrorText } from '@wirevault/ui/errorText';

	const props = defineProps<{
		mode: 'new' | 'rename' | 'delete';
		scope: DataScope;
		// The collection to rename or delete.
		collection?: DataEntry<CollectionDef>;
	}>();
	const open = defineModel<boolean>('open', { required: true });
	const { t } = useI18n();
	const errorText = useErrorText();
	const data = useDataStore();

	const name = ref('');
	const error = ref('');
	const busy = ref(false);

	watch(open, (now) => {
		if (!now) return;
		error.value = '';
		name.value =
			props.mode === 'new' ? '' : (props.collection?.def.name ?? '');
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
			else
				await data.saveCollection(
					props.scope,
					props.mode === 'new' ? null : (props.collection?.id ?? ''),
					name.value.trim(),
					// A new one at the top level, a renamed one where it is.
					(props.mode === 'rename' &&
						props.collection?.def.parentId) ||
						null
				);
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
					{{ t('collections.deleteBody', { name }) }}
				</p>
				<label v-else class="flex flex-col gap-1">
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
