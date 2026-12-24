<script setup lang="ts">
	// A block of the settings, report and admin pages (boards Einstellungen,
	// Sicherheit, Verwaltung): a card with an optional title and hint; the
	// content goes in the default slot.
	defineProps<{ title?: string; hint?: string }>();
</script>

<template>
	<section
		class="flex min-w-0 flex-col gap-3 rounded-[20px] border border-line bg-card p-5"
	>
		<header v-if="title || $slots.actions" class="flex items-start gap-3">
			<div class="flex min-w-0 flex-1 flex-col gap-0.5">
				<h2
					v-if="title"
					class="m-0 text-lg font-semibold tracking-tight"
				>
					{{ title }}
				</h2>
				<p v-if="hint" class="m-0 text-muted">{{ hint }}</p>
			</div>
			<slot name="actions" />
		</header>
		<slot />
	</section>
</template>
