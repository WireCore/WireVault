<script setup lang="ts">
	import { Info } from '@lucide/vue';
	import {
		IconButton,
		Popover,
		PopoverContent,
		PopoverTrigger,
	} from '@wirecore/wirelayer-vue';

	// A popover, not the Toggletip: the sidebar scrolls and would cut that off.
	defineOptions({ inheritAttrs: false });
	defineProps<{ title: string; text: string }>();
</script>

<template>
	<Popover placement="bottom-start">
		<PopoverTrigger>
			<IconButton
				v-bind="$attrs"
				:icon="Info"
				:label="title"
				:title="title"
				variant="text"
				size="xs"
				class="text-muted"
			/>
		</PopoverTrigger>
		<PopoverContent :title="title" class="max-w-80">
			<p class="text-sm text-muted">{{ text }}</p>
		</PopoverContent>
	</Popover>
</template>
