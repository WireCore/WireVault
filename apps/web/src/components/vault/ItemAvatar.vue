<script setup lang="ts">
	import { Avatar } from '@wirecore/wirelayer-vue';
	import { builtinIcon } from './typeIcons';

	// Entries are square, people round: a tile with the type's icon, or the
	// title's initials for logins and custom types. Its own picture comes first.
	defineProps<{
		type: string;
		title: string;
		icon?: string;
		size?: 'md' | 'lg';
	}>();
	// A login shows initials, as in the boards.
	const iconOf = (type: string) =>
		type === 'login' ? undefined : builtinIcon(type);
	const initials = (title: string) =>
		[...title.replace(/[^\p{L}\p{N}]/gu, '')]
			.slice(0, 2)
			.join('')
			.toUpperCase();
</script>

<template>
	<Avatar
		aria-hidden="true"
		shape="square"
		:size="size"
		:src="icon"
		:icon="iconOf(type)"
		:initials="iconOf(type) ? undefined : initials(title)"
		class="shrink-0"
	/>
</template>
