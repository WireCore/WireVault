<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { AppShell } from '@wirecore/wirelayer-vue';
	import AppHeader from './AppHeader.vue';
	import AppSidebar from './AppSidebar.vue';
	import { useNavStore } from './nav';

	// The frame of the signed-in pages (boards Main, Tresor-dunkel): the
	// sidebar runs the full height, the header with the quick search and the
	// account sits above the content. Below `lg` the sidebar is a drawer.
	// `navbar`: the sidebar with listeners for its dialogs (the vault page);
	// other pages get it as it is.
	defineSlots<{ navbar?(): unknown; default(): unknown }>();
	const { t } = useI18n();
	const route = useRoute();
	const nav = useNavStore();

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
	>
		<template #header><AppHeader /></template>
		<template #navbar
			><slot name="navbar"><AppSidebar /></slot
		></template>
		<slot />
	</AppShell>
</template>
