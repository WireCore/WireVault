<script setup lang="ts">
	import { ref } from 'vue';
	import { Upload } from '@lucide/vue';
	import { Button } from '@wirecore/wirelayer-vue';

	// The file choice of the boards (Anfrage-oeffentlich): a dashed box with
	// the file's name, its size and the limit, and "other file". The input
	// itself stays in the box, so the picker, the keyboard and a test's
	// `setInputFiles` all reach it.
	defineProps<{
		prompt: string;
		other: string;
		// Under the name: the size and the limit.
		hint: string;
		testid?: string;
	}>();
	const file = defineModel<File | null>({ required: true });
	const input = ref<HTMLInputElement>();
</script>

<template>
	<div
		class="flex flex-col items-center gap-2 rounded-xl border border-dashed border-line-2 px-4 py-6 text-center focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-fg"
	>
		<Upload aria-hidden="true" class="size-6 text-muted" />
		<span
			v-if="file"
			class="max-w-full truncate font-semibold"
			:title="file.name"
			>{{ file.name }}</span
		>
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
			@change="
				file = ($event.target as HTMLInputElement).files?.[0] ?? null
			"
		/>
	</div>
</template>
