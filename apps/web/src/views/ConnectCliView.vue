<script setup lang="ts">
	import { onBeforeUnmount, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import { createDesktopCode } from '@wirevault/client/lib/sessionApi';
	import {
		loopbackUrl,
		one,
		useConnectFlow,
		validPort,
	} from '../lib/connectFlow';

	// Opened by `wirevault login` with `mode=loopback` (port of its listener,
	// state, PKCE challenge) or `mode=paste` (state, challenge; for a CLI
	// without a browser). On a click it asks for a one-time code and either
	// sends the browser to the listener or shows the code. Parameters that do
	// not fit show an error and never request anything.
	const { t } = useI18n();
	// The code of `paste` lives in this ref only: not in the URL, not in storage.
	const code = ref('');
	const expired = ref(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const clear = () => {
		clearTimeout(timer);
		code.value = '';
	};
	onBeforeUnmount(clear);

	const query = useRoute().query;
	const mode = one(query.mode);
	// shortcut: a port in `paste` mode is ignored, not rejected.
	const port = one(query.port);
	const { valid, error, busy, done, reauth, connect } = useConnectFlow(
		(challenge) => createDesktopCode(challenge, 'cli'),
		(value, state) => {
			if (mode === 'paste') {
				code.value = value;
				timer = setTimeout(() => {
					clear();
					expired.value = true;
				}, 60_000);
			} else window.location.assign(loopbackUrl(port, value, state));
		}
	);
	const ok =
		valid && (mode === 'paste' || (mode === 'loopback' && validPort(port)));
	const copy = () => navigator.clipboard.writeText(code.value);
</script>

<template>
	<AuthLayout :title="t('connectCli.title')" :subtitle="t('connectCli.hint')">
		<div class="flex flex-col gap-4">
			<Alert v-if="!ok" status="danger" data-testid="connect-error">{{
				t('connectCli.invalid')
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
				<template v-else-if="code">
					<code
						class="break-all rounded bg-surface-2 p-3 font-mono"
						data-testid="connect-code"
						>{{ code }}</code
					>
					<Alert status="warn">{{ t('connectCli.pasteHint') }}</Alert>
					<Button
						variant="secondary"
						data-testid="connect-copy"
						@click="copy"
						>{{ t('connectCli.copy') }}</Button
					>
				</template>
				<Alert
					v-else-if="expired"
					status="warn"
					data-testid="connect-expired"
					>{{ t('connectCli.expired') }}</Alert
				>
				<Alert
					v-else-if="done"
					status="success"
					data-testid="connect-done"
					>{{ t('connectCli.done') }}</Alert
				>
				<Button
					v-else
					block
					:loading="busy"
					data-testid="connect-cli"
					@click="connect()"
					>{{ t('connectCli.connect') }}</Button
				>
			</template>
		</div>
	</AuthLayout>
</template>
