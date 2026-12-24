<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Alert, Code, Switch } from '@wirecore/wirelayer-vue';
	import { ipc, setIpcEnabled } from '../ipc/ipcStore';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

	const { t } = useI18n();
</script>

<template>
	<SettingsCard
		:title="t('desktopSettings.ipc.title')"
		:hint="t('desktopSettings.ipc.hint')"
	>
		<p class="m-0 text-sm text-muted">
			{{ t('desktopSettings.ipc.text') }}
		</p>
		<Switch
			:checked="ipc.enabled"
			data-testid="ipc-enabled"
			@update:checked="setIpcEnabled"
			>{{ t('desktopSettings.ipc.enable') }}</Switch
		>
		<Alert v-if="ipc.status?.error" status="warn" data-testid="ipc-error">{{
			t(`desktopSettings.ipc.errors.${ipc.status.error}`, {
				address: ipc.status.address ?? '',
			})
		}}</Alert>
		<template
			v-if="ipc.enabled && ipc.status?.running && ipc.status.address"
		>
			<p>{{ t('desktopSettings.ipc.address') }}</p>
			<Code :code="ipc.status.address" data-testid="ipc-address" />
		</template>
	</SettingsCard>
</template>
