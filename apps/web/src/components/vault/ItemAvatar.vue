<script setup lang="ts">
	import {
		Braces,
		CreditCard,
		Database,
		FileText,
		IdCard,
		KeyRound,
		Server,
		Wifi,
	} from '@lucide/vue';
	import { Avatar } from '@wirecore/wirelayer-vue';

	// Entries are square, people round: a tile with the type's icon, or the
	// title's initials for the types without one.
	defineProps<{
		type: string;
		title: string;
		size?: 'md' | 'lg';
	}>();
	const ICONS = {
		sshKey: KeyRound,
		card: CreditCard,
		identity: IdCard,
		note: FileText,
		apiCredential: Braces,
		wifi: Wifi,
		server: Server,
		database: Database,
	} as Record<string, typeof KeyRound>;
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
		:icon="ICONS[type]"
		:initials="ICONS[type] ? undefined : initials(title)"
		class="shrink-0"
	/>
</template>
