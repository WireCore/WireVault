<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Smartphone } from '@lucide/vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import ConnectLayout from '../components/ConnectLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import { createDesktopCode } from '@wirevault/client/lib/sessionApi';
	import { useConnectFlow } from '../lib/connectFlow';

	// Opened by the mobile app with a state and the PKCE challenge. On a click
	// it asks the server for a one-time code and sends the browser to the
	// app's own scheme, and nowhere else. Parameters that do not fit show an
	// error and never redirect.
	const { t } = useI18n();
	const { valid, error, busy, done, reauth, connect } = useConnectFlow(
		(challenge) => createDesktopCode(challenge, 'mobile'),
		(code, state) =>
			window.location.assign(
				`wirevault://connect?${new URLSearchParams({ code, state })}`
			)
	);
</script>

<template>
	<ConnectLayout
		:icon="Smartphone"
		:title="t('connectMobile.title')"
		:subtitle="t('connectMobile.hint')"
	>
		<div class="flex flex-col gap-4">
			<Alert v-if="!valid" status="danger" data-testid="connect-error">{{
				t('connectMobile.invalid')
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
					>{{ t('connectMobile.done') }}</Alert
				>
				<Button
					v-else
					size="lg"
					block
					:loading="busy"
					data-testid="connect-mobile"
					@click="connect()"
					>{{ t('connectMobile.connect') }}</Button
				>
			</template>
		</div>
	</ConnectLayout>
</template>
