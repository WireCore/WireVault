<script setup lang="ts">
	import { computed, type Component } from 'vue';
	import { avatarIcon } from './icons';

	/// The own picture or icon of a vault, folder or collection, or `fallback`.
	/// The caller sets the size.
	const props = defineProps<{ icon?: string | null; fallback?: Component }>();
	const own = computed(() => avatarIcon(props.icon ?? undefined));
</script>

<template>
	<img
		v-if="own.src"
		:src="own.src"
		alt=""
		class="shrink-0 rounded-[5px] object-cover"
	/>
	<!-- The padding: a drawn icon is smaller than a picture of the same size. -->
	<component
		:is="own.icon ?? fallback"
		v-else-if="own.icon ?? fallback"
		class="shrink-0 p-0.5"
		aria-hidden="true"
	/>
</template>
