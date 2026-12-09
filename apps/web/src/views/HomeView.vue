<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import { Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import { useSessionStore } from '../stores/session';

	const { t } = useI18n();
	const router = useRouter();
	const session = useSessionStore();

	async function signOut() {
		await session.signOut();
		await router.push({ name: 'login' });
	}
</script>

<template>
	<AuthLayout
		:title="t('home.title')"
		:subtitle="t('home.signedInAs', { email: session.user?.email })"
	>
		<p>{{ t('home.locked') }}</p>
		<template #footer>
			<RouterLink :to="{ name: 'settings' }">{{
				t('home.settings')
			}}</RouterLink>
			<RouterLink
				v-if="session.user?.instanceRole === 'admin'"
				:to="{ name: 'admin' }"
				>{{ t('home.admin') }}</RouterLink
			>
			<Button variant="secondary" @click="signOut">{{
				t('home.signOut')
			}}</Button>
		</template>
	</AuthLayout>
</template>
