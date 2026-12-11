<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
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
	<main class="mx-auto flex max-w-xl flex-col gap-8 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">
				{{ t('twoFactorSetup.title') }}
			</h1>
			<p>{{ t('twoFactorSetup.subtitle') }}</p>
		</header>
		<Alert v-if="session.hasSecondFactor" status="success">{{
			t('twoFactorSetup.ready')
		}}</Alert>
		<TwoFactorSettings @codes="codesShown = $event" />
		<PasskeySettings />
		<footer class="flex gap-2">
			<Button
				:disabled="!session.hasSecondFactor || codesShown"
				@click="router.push(target())"
				>{{ t('twoFactorSetup.continue') }}</Button
			>
			<Button variant="secondary" @click="signOut">{{
				t('settings.signOut')
			}}</Button>
		</footer>
	</main>
</template>
