<script setup lang="ts">
	import { onBeforeUnmount, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute } from 'vue-router';
	import { Clock, Copy, SquareTerminal } from '@lucide/vue';
	import { Alert, Button, IconButton } from '@wirecore/wirelayer-vue';
	import ConnectLayout from '../components/ConnectLayout.vue';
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
	<ConnectLayout
		:icon="SquareTerminal"
		:title="t('connectCli.title')"
		:subtitle="t('connectCli.hint')"
	>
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
				<div v-else-if="code" class="flex flex-col gap-1.5">
					<span class="text-[13px] font-medium">{{
						t('connectCli.codeLabel')
					}}</span>
					<div
						class="flex items-center gap-2 rounded-xl border border-line bg-bg-2 py-2.5 pe-1.5 ps-3.5"
					>
						<code
							class="min-w-0 flex-1 font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere]"
							data-testid="connect-code"
							>{{ code }}</code
						>
						<IconButton
							variant="text"
							:icon="Copy"
							:label="t('connectCli.copy')"
							data-testid="connect-copy"
							@click="copy"
						/>
					</div>
					<span class="flex items-center gap-1.5 text-xs text-muted"
						><Clock aria-hidden="true" class="size-3.5" />{{
							t('connectCli.validFor')
						}}</span
					>
				</div>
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
					size="lg"
					block
					:loading="busy"
					data-testid="connect-cli"
					@click="connect()"
					>{{ t('connectCli.connect') }}</Button
				>
			</template>
		</div>
	</ConnectLayout>
</template>
