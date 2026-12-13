<script setup lang="ts">
	import { ref } from 'vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useI18n } from 'vue-i18n';
	import AuthLayout from '@web/components/AuthLayout.vue';
	import ConnectView from './views/ConnectView.vue';
	import { disconnect, session } from './session';

	const { t } = useI18n();
	const busy = ref(false);

	async function stop() {
		busy.value = true;
		await disconnect().finally(() => (busy.value = false));
	}
</script>

<template>
	<ConnectView v-if="session.state !== 'connected'" />
	<!-- Unlocking and the vault come with T6. -->
	<AuthLayout v-else :title="t('app.name')" :subtitle="t('desktop.subtitle')">
		<div class="flex flex-col gap-4">
			<Alert status="success" data-testid="connected">{{
				t('desktop.connected', { server: session.server })
			}}</Alert>
			<Alert v-if="session.noKeystore" status="warn">{{
				t('connect.noKeystore')
			}}</Alert>
		</div>
		<template #footer>
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="disconnect"
				@click="stop"
				>{{ t('desktop.disconnect') }}</Button
			>
		</template>
	</AuthLayout>
</template>
