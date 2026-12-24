<script setup lang="ts">
	import { ref } from 'vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import {
		useItemsStore,
		type DecryptedItem,
	} from '@wirevault/client/stores/items';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { useCollectionGroups } from './collectionGroups';

	const props = defineProps<{ entry: DecryptedItem }>();
	const items = useItemsStore();
	const errorText = useErrorText();
	const error = ref('');

	const groups = useCollectionGroups(() => props.entry);

	async function toggle(collectionId: string, on: boolean) {
		error.value = '';
		try {
			await items.setCollection(props.entry.id, collectionId, on);
		} catch (e) {
			error.value = errorText(e);
		}
	}
</script>

<template>
	<div
		v-if="groups.length"
		class="flex flex-col gap-1"
		data-testid="item-collections"
	>
		<div
			v-for="group in groups"
			:key="group.id"
			role="group"
			:aria-label="group.name"
			:data-testid="`item-collections-${group.id}`"
			class="flex flex-wrap items-center gap-1"
		>
			<span class="text-sm">{{ group.name }}:</span>
			<template v-if="group.writable">
				<Button
					v-for="c in group.entries"
					:key="c.id"
					size="sm"
					variant="secondary"
					:data-testid="`assign-${c.id}`"
					:aria-pressed="group.assigned.includes(c.id)"
					@click="toggle(c.id, !group.assigned.includes(c.id))"
					>{{ c.def.name }}</Button
				>
			</template>
			<template v-else>
				<span
					v-for="c in group.entries.filter((e) =>
						group.assigned.includes(e.id)
					)"
					:key="c.id"
					class="text-sm"
					:data-testid="`assigned-${c.id}`"
					>{{ c.def.name }}</span
				>
			</template>
		</div>
		<Alert v-if="error" status="danger" data-testid="collection-error">{{
			error
		}}</Alert>
	</div>
</template>
