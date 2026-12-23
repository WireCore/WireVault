<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { AppWindow } from '@lucide/vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import ConnectLayout from '../components/ConnectLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import { createDesktopCode } from '@wirevault/client/lib/sessionApi';
	import {
		loopbackUrl,
		one,
		useConnectFlow,
		validPort,
	} from '../lib/connectFlow';

	// Opened by the desktop app with the port of its loopback listener, a
	// state and the PKCE challenge. On a click it asks the server for a
	// one-time code and sends the browser to that listener, and nowhere else.
	// Parameters that do not fit show an error and never redirect.
	const { t } = useI18n();
	const port = one(useRoute().query.port);
	const { valid, error, busy, done, reauth, connect } = useConnectFlow(
		createDesktopCode,
		(code, state) => window.location.assign(loopbackUrl(port, code, state))
	);
	const portOk = validPort(port);
</script>

<template>
	<ConnectLayout
		:icon="AppWindow"
		:title="t('connectDesktop.title')"
		:subtitle="t('connectDesktop.hint')"
	>
		<div class="flex flex-col gap-4">
			<Alert
				v-if="!valid || !portOk"
				status="danger"
				data-testid="connect-error"
				>{{ t('connectDesktop.invalid') }}</Alert
			>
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
					size="lg"
					block
					:loading="busy"
					data-testid="connect-desktop"
					@click="connect()"
					>{{ t('connectDesktop.connect') }}</Button
				>
			</template>
		</div>
	</ConnectLayout>
</template>
