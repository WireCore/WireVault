<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';

	const { t } = useI18n();
</script>

<template>
	<AuthLayout
		:title="t('auth.loginTitle')"
		:subtitle="t('auth.loginSubtitle')"
	>
		<AuthForm kind="login" />
	</AuthLayout>
</template>
