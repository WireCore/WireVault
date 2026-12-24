<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Server } from '@lucide/vue';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useAppHost } from '@web/host';
	import { session } from '../session';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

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
	<SettingsCard :title="t('desktopSettings.server.title')">
		<div
			class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line px-3 py-2.5"
		>
			<span
				aria-hidden="true"
				class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-bg-2 text-muted"
				><Server class="size-4"
			/></span>
			<div class="flex min-w-0 flex-1 basis-48 flex-col">
				<span
					class="font-semibold [overflow-wrap:anywhere]"
					data-testid="server"
					>{{ session.server }}</span
				>
				<span class="text-[13px] text-muted [overflow-wrap:anywhere]"
					>{{ t('desktopSettings.server.connectedAs') }}
					<span data-testid="account">{{
						session.userId
					}}</span></span
				>
			</div>
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="disconnect"
				@click="disconnect"
				>{{ t('desktop.disconnect') }}</Button
			>
		</div>
		<Alert v-if="session.noKeystore" status="warn">{{
			t('connect.noKeystore')
		}}</Alert>
		<p class="m-0 text-sm text-muted">
			{{ t('desktopSettings.server.accountHint') }}
		</p>
		<div class="flex flex-wrap gap-2">
			<Button
				variant="secondary"
				data-testid="account-web"
				@click="host.openWebApp('/settings')"
				>{{ t('desktopSettings.server.accountWeb') }}</Button
			>
		</div>
		<p class="m-0 text-sm text-muted">
			{{ t('desktopSettings.server.disconnectHint') }}
		</p>
	</SettingsCard>
</template>
