<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { ref } from 'vue';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthForm from '../components/AuthForm.vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import { authClient } from '../lib/authClient';
	import { signInWithWireCloud } from '../lib/reauth';
	import { returnTo } from '../lib/returnTo';
	import { useSessionStore } from '@wirevault/client/stores/session';

	const i18n = useI18n();
	const { t } = i18n;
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
	// `wirecloud` mode: WireCloud refused the sign-in (`wc_error`), or the
	// OIDC flow itself failed (`error`).
	const refusal =
		typeof query.wc_error === 'string' &&
		i18n.te(`wirecloud.errors.${query.wc_error}`)
			? t(`wirecloud.errors.${query.wc_error}`)
			: query.wc_error || query.error
				? t('wirecloud.failed')
				: '';

	// Stays busy after a start: the browser is on its way to WireCloud.
	const busy = ref(false);
	async function wirecloud() {
		if (busy.value) return;
		error.value = '';
		busy.value = true;
		try {
			const { error: e } = await signInWithWireCloud(
				returnTo(query) ?? '/'
			);
			if (!e) return;
		} catch {
			// Failed like a refusal.
		}
		error.value = t('wirecloud.failed');
		busy.value = false;
	}

	async function passkey() {
		error.value = '';
		try {
			const { error: e } = await authClient.signIn.passkey();
			if (e) {
				error.value = t('passkey.signInFailed');
				return;
			}
			await session.load();
			await router.push(returnTo(query) ?? { name: 'home' });
		} catch {
			error.value = t('errors.generic');
		}
	}
</script>

<template>
	<AuthLayout
		:title="t('auth.loginTitle')"
		:subtitle="
			session.wirecloud
				? t('wirecloud.loginSubtitle')
				: t('auth.loginSubtitle')
		"
	>
		<Alert v-if="verified" status="success" class="mb-4">{{
			t('auth.verified')
		}}</Alert>
		<Alert v-if="signedOut" status="info" class="mb-4">{{
			t('auth.signedOut')
		}}</Alert>
		<template v-if="session.wirecloud">
			<Alert v-if="refusal || error" status="danger" class="mb-4">{{
				error || refusal
			}}</Alert>
			<Button block :loading="busy" @click="wirecloud">{{
				t('wirecloud.signIn')
			}}</Button>
		</template>
		<AuthForm v-else kind="login" />
		<template v-if="webauthn && !session.wirecloud">
			<Alert v-if="error" status="danger" class="mt-4">{{ error }}</Alert>
			<Button variant="secondary" block class="mt-4" @click="passkey">{{
				t('passkey.signIn')
			}}</Button>
		</template>
	</AuthLayout>
</template>
