<script setup lang="ts">
	import type { Component } from 'vue';
	import { Avatar } from '@wirecore/wirelayer-vue';

	// One row of the sharing, Send and emergency lists (boards Tresor-teilen,
	// Send, Notfallzugriff): a round avatar for a person, a square tile with
	// an icon for everything else; the name and a line under it; the controls
	// of the row in the default slot. "Persons round, entries square."
	defineProps<{
		title: string;
		subtitle?: string;
		// Initials of a person; without it the tile with `icon`.
		person?: string;
		icon?: Component;
		titleTestid?: string;
	}>();
</script>

<template>
	<li
		class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line px-3 py-2.5"
	>
		<Avatar v-if="person" :name="person" />
		<span
			v-else
			aria-hidden="true"
			class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-bg-2 text-muted"
			><component :is="icon" v-if="icon" class="size-4"
		/></span>
		<div class="flex min-w-0 flex-1 basis-40 flex-col">
			<span
				class="truncate font-semibold"
				:title="title"
				:data-testid="titleTestid"
				>{{ title }}</span
			>
			<span
				v-if="subtitle"
				class="truncate text-[13px] text-muted"
				:title="subtitle"
				>{{ subtitle }}</span
			>
			<slot name="extra" />
		</div>
		<div class="flex shrink-0 items-center gap-1.5"><slot /></div>
		<div v-if="$slots.after" class="basis-full"><slot name="after" /></div>
	</li>
</template>
