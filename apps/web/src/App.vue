<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		ConfirmDialog,
		LocaleProvider,
		Toaster,
	} from '@wirecore/wirelayer-vue';
	import RecoveryBanner from './components/vault/RecoveryBanner.vue';

	const { locale } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale"
		><RecoveryBanner />
		<RouterView />
		<ConfirmDialog />
		<Toaster />
	</LocaleProvider>
</template>
