<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { RotateCw } from '@lucide/vue';
	import { Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();

	// The guard runs again for the page the user wanted.
	const host = window.location.host;
	const retry = () => router.push(String(route.query.to ?? '/'));
</script>

<template>
	<AuthLayout
		:title="t('offline.title')"
		:subtitle="t('offline.subtitle', { host })"
		scene="down"
	>
		<p class="m-0">{{ t('offline.body') }}</p>
		<Button size="lg" block :leading-icon="RotateCw" @click="retry">{{
			t('offline.retry')
		}}</Button>
	</AuthLayout>
</template>
