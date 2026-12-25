<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { computed, onMounted, onUnmounted, ref } from 'vue';
	import { useRoute, useRouter } from 'vue-router';
	import { Fingerprint } from '@lucide/vue';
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
	// The form on screen: the second step has its own heading (boards
	// "Zwei-Faktor-Code" and "Backup-Code").
	const step = ref<'login' | 'totp' | 'backup'>('login');
	const heading = computed(() =>
		step.value === 'backup'
			? ['twoFactor.backupTitle', 'twoFactor.backupSubtitle']
			: step.value === 'totp'
				? ['twoFactor.stepTitle', 'twoFactor.stepSubtitle']
				: [
						'auth.loginTitle',
						session.wirecloud
							? 'wirecloud.loginSubtitle'
							: 'auth.loginSubtitle',
					]
	);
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
	// "Back" from WireCloud restores this page from the bfcache with the
	// button still busy: a restored page starts over.
	const restored = (e: PageTransitionEvent) => {
		if (e.persisted) busy.value = false;
	};
	onMounted(() => window.addEventListener('pageshow', restored));
	onUnmounted(() => window.removeEventListener('pageshow', restored));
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
	<AuthLayout :title="t(heading[0])" :subtitle="t(heading[1])">
		<Alert v-if="verified" status="success">{{ t('auth.verified') }}</Alert>
		<Alert v-if="signedOut" status="info">{{ t('auth.signedOut') }}</Alert>
		<template v-if="session.wirecloud">
			<Alert
				v-if="refusal || error"
				status="danger"
				:title="
					query.wc_error === 'no_grant' && !error
						? t('wirecloud.noGrantTitle')
						: undefined
				"
				>{{ error || refusal }}</Alert
			>
			<Button size="lg" block :loading="busy" @click="wirecloud">{{
				t('wirecloud.signIn')
			}}</Button>
		</template>
		<AuthForm v-else kind="login" :headings="false" @step="step = $event" />
		<template v-if="webauthn && !session.wirecloud && step === 'login'">
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<div class="flex items-center gap-3">
				<div class="h-px flex-1 bg-line" />
				<span class="text-xs text-muted">{{ t('auth.or') }}</span>
				<div class="h-px flex-1 bg-line" />
			</div>
			<Button
				variant="outline"
				size="lg"
				block
				:leading-icon="Fingerprint"
				@click="passkey"
				>{{ t('passkey.signIn') }}</Button
			>
		</template>
	</AuthLayout>
</template>
