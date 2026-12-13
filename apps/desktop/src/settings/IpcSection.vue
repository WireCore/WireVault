<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import { Alert, Code, Switch } from '@wirecore/wirelayer-vue';
	import { ipc, setIpcEnabled } from '../ipc/ipcStore';

	const { t } = useI18n();
</script>

<template>
	<section class="flex flex-col gap-3">
		<h2 class="text-lg font-semibold">
			{{ t('desktopSettings.ipc.title') }}
		</h2>
		<p>{{ t('desktopSettings.ipc.text') }}</p>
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
	</section>
</template>
