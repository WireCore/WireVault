<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import PasskeySettings from '../components/auth/PasskeySettings.vue';
	import TwoFactorSettings from '../components/auth/TwoFactorSettings.vue';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const session = useSessionStore();
	// Backup codes on screen: Continue waits until they are confirmed.
	const codesShown = ref(false);

	// Only local paths: the target comes from the address bar.
	function target() {
		const to = route.query.to;
		return typeof to === 'string' && /^\/(?!\/)/.test(to) ? to : '/';
	}

	async function signOut() {
		await session.signOut();
		await router.push({ name: 'login' });
	}
</script>

<template>
	<AuthLayout
		:width="460"
		:title="t('twoFactorSetup.title')"
		:subtitle="t('twoFactorSetup.subtitle')"
	>
		<Alert v-if="session.hasSecondFactor" status="success">{{
			t('twoFactorSetup.ready')
		}}</Alert>
		<TwoFactorSettings @codes="codesShown = $event" />
		<PasskeySettings />
		<div class="flex gap-2">
			<Button
				size="lg"
				:disabled="!session.hasSecondFactor || codesShown"
				@click="router.push(target())"
				>{{ t('twoFactorSetup.continue') }}</Button
			>
			<Button size="lg" variant="secondary" @click="signOut">{{
				t('settings.signOut')
			}}</Button>
		</div>
	</AuthLayout>
</template>
