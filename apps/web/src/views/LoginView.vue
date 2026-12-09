<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { Alert } from '@wirecore/wirelayer-vue';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';

	const { t } = useI18n();
	// The mailed verification link lands here with `?verified=1`.
	const verified = useRoute().query.verified === '1';
</script>

<template>
	<AuthLayout
		:title="t('auth.loginTitle')"
		:subtitle="t('auth.loginSubtitle')"
	>
		<Alert v-if="verified" status="success" class="mb-4">{{
			t('auth.verified')
		}}</Alert>
		<AuthForm kind="login" />
	</AuthLayout>
</template>
