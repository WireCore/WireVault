<script setup lang="ts">
	import { ref } from 'vue';
	import { Upload } from '@lucide/vue';
	import { Button } from '@wirecore/wirelayer-vue';
	import { useFileDrop } from '../lib/fileDrop';

	// The file choice of the boards (Anfrage-oeffentlich): a dashed box with
	// the file's name, its size and the limit, and "other file". The input
	// itself stays in the box, so the picker, the keyboard and a test's
	// `setInputFiles` all reach it.
	defineProps<{
		prompt: string;
		other: string;
		// Says that a file can be dropped here.
		drop: string;
		// Under the name: the size and the limit.
		hint?: string;
		testid?: string;
	}>();
	const file = defineModel<File | null>({ required: true });
	const input = ref<HTMLInputElement>();
	const { dragging, on } = useFileDrop((dropped) => (file.value = dropped));

	function pick(event: Event) {
		const chosen = event.target as HTMLInputElement;
		file.value = chosen.files?.[0] ?? null;
		// The same file can be chosen again.
		chosen.value = '';
	}
</script>

<template>
	<div
		class="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-fg"
		:class="dragging ? 'border-primary bg-line/60' : 'border-line-2'"
		v-on="on"
	>
		<Upload aria-hidden="true" class="size-6 text-muted" />
		<span
			v-if="file"
			class="max-w-full truncate font-semibold"
			:title="file.name"
			>{{ file.name }}</span
		>
		<span v-else class="text-sm">{{ drop }}</span>
		<span v-if="hint" class="text-[13px] text-muted">{{ hint }}</span>
		<Button
			variant="text"
			size="sm"
			type="button"
			tabindex="-1"
			@click="input?.click()"
			>{{ file ? other : prompt }}</Button
		>
		<input
			ref="input"
			type="file"
			class="sr-only"
			:aria-label="prompt"
			:data-testid="testid"
			@change="pick"
		/>
	</div>
</template>
