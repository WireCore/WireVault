<script setup lang="ts">
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useI18n } from 'vue-i18n';
	import AuthLayout from '@web/components/AuthLayout.vue';

	const { t } = useI18n();
</script>

<template>
	<AuthLayout :title="t('app.name')" :subtitle="t('desktop.subtitle')">
		<Alert status="info">{{ t('desktop.notConnected') }}</Alert>
		<template #footer>
			<!-- Connecting comes with T5. -->
			<Button disabled>{{ t('desktop.connect') }}</Button>
		</template>
	</AuthLayout>
</template>
