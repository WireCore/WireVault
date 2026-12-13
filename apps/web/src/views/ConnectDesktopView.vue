<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { createDesktopCode } from '@wirevault/client/lib/sessionApi';
	import { useErrorText } from '@wirevault/ui/errorText';

	// Opened by the desktop app with the port of its loopback listener, a
	// state and the PKCE challenge. On a click it asks the server for a
	// one-time code and sends the browser to that listener, and nowhere else.
	// Parameters that do not fit show an error and never redirect.
	const { t } = useI18n();
	const errorText = useErrorText();
	const query = useRoute().query;

	const one = (value: unknown) => (typeof value === 'string' ? value : '');
	const port = one(query.port);
	const state = one(query.state);
	const challenge = one(query.challenge);
	const valid =
		/^[1-9]\d{3,4}$/.test(port) &&
		Number(port) >= 1024 &&
		Number(port) <= 65535 &&
		/^[A-Za-z0-9_-]{22,64}$/.test(state) &&
		/^[A-Za-z0-9_-]{43}$/.test(challenge);

	const error = ref('');
	const busy = ref(false);
	const done = ref(false);
	// Set on 403 A-RA: connects again after the fresh sign-in.
	const reauth = ref(false);

	async function connect(retry = false) {
		error.value = '';
		reauth.value = false;
		busy.value = true;
		try {
			const code = await createDesktopCode(challenge);
			const url = new URL('http://127.0.0.1:' + port + '/callback');
			url.searchParams.set('code', code);
			url.searchParams.set('state', state);
			done.value = true;
			window.location.assign(url.href);
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) reauth.value = true;
			else error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<AuthLayout
		:title="t('connectDesktop.title')"
		:subtitle="t('connectDesktop.hint')"
	>
		<div class="flex flex-col gap-4">
			<Alert v-if="!valid" status="danger" data-testid="connect-error">{{
				t('connectDesktop.invalid')
			}}</Alert>
			<template v-else>
				<Alert
					v-if="error"
					status="danger"
					data-testid="connect-error"
					>{{ error }}</Alert
				>
				<ReauthPrompt
					v-if="reauth"
					@done="connect(true)"
					@cancel="reauth = false"
				/>
				<Alert
					v-else-if="done"
					status="success"
					data-testid="connect-done"
					>{{ t('connectDesktop.done') }}</Alert
				>
				<Button
					v-else
					block
					:loading="busy"
					data-testid="connect-desktop"
					@click="connect()"
					>{{ t('connectDesktop.connect') }}</Button
				>
			</template>
		</div>
	</AuthLayout>
</template>
