<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { LocaleProvider } from '@wirecore/wirelayer-vue';

	const { locale } = useI18n();
</script>

<template>
	<LocaleProvider :locale="locale"><RouterView /></LocaleProvider>
</template>
