<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import {
		ConfirmDialog,
		LocaleProvider,
		Toaster,
	} from '@wirecore/wirelayer-vue';

	const { locale } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale"
		><RouterView />
		<ConfirmDialog />
		<Toaster />
	</LocaleProvider>
</template>
