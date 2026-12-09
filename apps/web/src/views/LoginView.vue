<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { ref } from 'vue';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import { authClient } from '../lib/authClient';
	import { useSessionStore } from '../stores/session';

	const { t } = useI18n();
	// The mailed verification link lands here with `?verified=1`, a cancelled
	// fresh-session step with `?signedOut=1`.
	const query = useRoute().query;
	const verified = query.verified === '1';
	const signedOut = query.signedOut === '1';
	const router = useRouter();
	const session = useSessionStore();
	// Without WebAuthn in the browser there is no passkey button.
	const webauthn = !!window.PublicKeyCredential;
	const error = ref('');

	async function passkey() {
		error.value = '';
		try {
			const { error: e } = await authClient.signIn.passkey();
			if (e) {
				error.value = t('passkey.signInFailed');
				return;
			}
			await session.load();
			await router.push({ name: 'home' });
		} catch {
			error.value = t('errors.generic');
		}
	}
</script>

<template>
	<AuthLayout
		:title="t('auth.loginTitle')"
		:subtitle="t('auth.loginSubtitle')"
	>
		<Alert v-if="verified" status="success" class="mb-4">{{
			t('auth.verified')
		}}</Alert>
		<Alert v-if="signedOut" status="info" class="mb-4">{{
			t('auth.signedOut')
		}}</Alert>
		<AuthForm kind="login" />
		<template v-if="webauthn">
			<Alert v-if="error" status="danger" class="mt-4">{{ error }}</Alert>
			<Button variant="secondary" block class="mt-4" @click="passkey">{{
				t('passkey.signIn')
			}}</Button>
		</template>
	</AuthLayout>
</template>
