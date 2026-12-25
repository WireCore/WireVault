<script setup lang="ts">
	import { onBeforeUnmount, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Puzzle } from '@lucide/vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import ConnectLayout from '../components/ConnectLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { createExtensionSession } from '@wirevault/client/lib/sessionApi';
	import { useErrorText } from '@wirevault/ui/errorText';

	// Opened by the extension: on a click, asks the extension whether it waits
	// for a connect, then the server for the extension's own session, and
	// posts the token to this page's own origin, where only the extension's
	// content script picks it up. Without an answer no session is created.
	// The token stays in memory: never in the address, storage or the page.
	const HELLO_MS = 5000;
	const { t } = useI18n();
	const errorText = useErrorText();

	const state = ref<'ready' | 'waiting' | 'done'>('ready');
	const error = ref('');
	const busy = ref(false);
	// Set on 403 A-RA: connects again after the fresh sign-in.
	const reauth = ref(false);
	// Resolves the hello in flight on the extension's `wirevault:ready`.
	let ready: (() => void) | null = null;

	/// Whether the extension answers the hello within `HELLO_MS`.
	function extensionReady() {
		return new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => {
				ready = null;
				resolve(false);
			}, HELLO_MS);
			ready = () => {
				clearTimeout(timer);
				ready = null;
				resolve(true);
			};
			const origin = window.location.origin;
			window.postMessage({ type: 'wirevault:hello' }, origin);
		});
	}

	async function connect(retry = false) {
		error.value = '';
		reauth.value = false;
		busy.value = true;
		try {
			if (!(await extensionReady())) {
				error.value = t('connectExtension.notFound');
				return;
			}
			const { token, sessionId, userId, name, email } =
				await createExtensionSession();
			state.value = 'waiting';
			const origin = window.location.origin;
			window.postMessage(
				{
					type: 'wirevault:connect',
					token,
					sessionId,
					userId,
					server: origin,
					name,
					email,
				},
				origin
			);
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) reauth.value = true;
			else error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}

	// Answers count only from this very window: ready to a hello in flight,
	// success once the extension confirms.
	function onMessage(event: MessageEvent) {
		if (event.origin !== window.location.origin || event.source !== window)
			return;
		const type = (event.data as { type?: unknown } | null)?.type;
		if (type === 'wirevault:ready') ready?.();
		else if (type === 'wirevault:connected' && state.value === 'waiting')
			state.value = 'done';
	}
	window.addEventListener('message', onMessage);
	onBeforeUnmount(() => window.removeEventListener('message', onMessage));
</script>

<template>
	<ConnectLayout
		:icon="Puzzle"
		:title="t('connectExtension.title')"
		:subtitle="t('connectExtension.hint')"
	>
		<div class="flex flex-col gap-4">
			<Alert v-if="error" status="danger" data-testid="connect-error">{{
				error
			}}</Alert>
			<ReauthPrompt
				v-if="reauth"
				@done="connect(true)"
				@cancel="reauth = false"
			/>
			<Alert
				v-else-if="state === 'done'"
				status="success"
				data-testid="connect-done"
				>{{ t('connectExtension.done') }}</Alert
			>
			<Alert
				v-else-if="state === 'waiting'"
				status="info"
				data-testid="connect-waiting"
				>{{ t('connectExtension.waiting') }}</Alert
			>
			<Button
				v-else
				size="lg"
				block
				:loading="busy"
				data-testid="connect-extension"
				@click="connect()"
				>{{ t('connectExtension.connect') }}</Button
			>
		</div>
	</ConnectLayout>
</template>
