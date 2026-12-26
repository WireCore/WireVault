<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { AppShell } from '@wirecore/wirelayer-vue';
	import AppHeader from './AppHeader.vue';
	import AppSidebar from './AppSidebar.vue';
	import { bannerSlot } from './bannerSlot';
	import { useNavStore } from './nav';

	// The frame of the signed-in pages (boards Main, Tresor-dunkel): the
	// sidebar runs the full height, the header with the quick search and the
	// account sits above the content. Below `lg` the sidebar is a drawer.

	// `flush`: the page lays out the main area itself (list and detail
	// pane of the vault), without the shell's padding.
	defineProps<{ flush?: boolean }>();
	const { t } = useI18n();
	const route = useRoute();
	const nav = useNavStore();
	const setBannerSlot = (el: unknown) =>
		(bannerSlot.value = el as HTMLElement | null);

	// The drawer closes once a filter or a page is chosen.
	const navOpen = ref(false);
	watch([() => nav.filter, () => route.fullPath], () => {
		navOpen.value = false;
	});
</script>

<template>
	<AppShell
		v-model:navbar-open="navOpen"
		layout="navbar-first"
		:navbar-label="t('vault.navLabel')"
		:classes="flush ? { main: 'p-0' } : undefined"
	>
		<template #header><AppHeader /></template>
		<template #navbar><AppSidebar /></template>
		<!-- Flush pages have no padding of their own: the pending card gets it here. -->
		<div
			:ref="setBannerSlot"
			:class="flush && '[&_[data-pending-stack]]:p-4'"
		/>
		<slot />
	</AppShell>
</template>
