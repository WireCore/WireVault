<script setup lang="ts">
	import type { FieldJs } from '@wirevault/core-wasm';
	import SharedFieldView from '@wirevault/ui/FieldView.vue';
	import SshExport from './SshExport.vue';

	// The shared field view plus the web's SSH key export.
	defineProps<{
		field: FieldJs;
		label: string;
		leak?: number;
		// Names the files of an SSH key export.
		title?: string;
	}>();
	const emit = defineEmits<{ copied: [] }>();
</script>

<template>
	<SharedFieldView
		:field="field"
		:label="label"
		:leak="leak"
		@copied="emit('copied')"
	>
		<template #ssh-export="{ ssh }">
			<SshExport :ssh="ssh" :title="title ?? ''" />
		</template>
	</SharedFieldView>
</template>
