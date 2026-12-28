<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		ConfirmDialog,
		LocaleProvider,
		RecipesProvider,
		Toaster,
	} from '@wirecore/wirelayer-vue';
	import { recipes } from './recipes';
	import RecoveryBanner from './components/vault/RecoveryBanner.vue';

	const { locale } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale"
		><RecipesProvider :recipes="recipes"
			><RecoveryBanner />
			<RouterView />
			<ConfirmDialog />
			<Toaster />
		</RecipesProvider>
	</LocaleProvider>
</template>
