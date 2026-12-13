<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useAppHost } from '@web/host';
	import { session } from '../session';

	const { t } = useI18n();
	const host = useAppHost();
	const busy = ref(false);

	// Locks, ends the session and deletes the account's local data.
	async function disconnect() {
		busy.value = true;
		await host.signOut().finally(() => (busy.value = false));
	}
</script>

<template>
	<section class="flex flex-col gap-3">
		<h2 class="text-lg font-semibold">
			{{ t('desktopSettings.server.title') }}
		</h2>
		<dl class="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
			<dt>{{ t('desktopSettings.server.server') }}</dt>
			<dd data-testid="server">{{ session.server }}</dd>
			<dt>{{ t('desktopSettings.server.account') }}</dt>
			<dd data-testid="account">{{ session.userId }}</dd>
		</dl>
		<Alert v-if="session.noKeystore" status="warn">{{
			t('connect.noKeystore')
		}}</Alert>
		<p>{{ t('desktopSettings.server.accountHint') }}</p>
		<div class="flex flex-wrap gap-2">
			<Button
				variant="secondary"
				data-testid="account-web"
				@click="host.openWebApp('/settings')"
				>{{ t('desktopSettings.server.accountWeb') }}</Button
			>
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="disconnect"
				@click="disconnect"
				>{{ t('desktop.disconnect') }}</Button
			>
		</div>
		<p class="text-sm">{{ t('desktopSettings.server.disconnectHint') }}</p>
	</section>
</template>
