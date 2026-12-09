<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();

	// The guard runs again for the page the user wanted.
	const retry = () => router.push(String(route.query.to ?? '/'));
</script>

<template>
	<AuthLayout :title="t('offline.title')" :subtitle="t('offline.subtitle')">
		<Button block @click="retry">{{ t('offline.retry') }}</Button>
	</AuthLayout>
</template>
