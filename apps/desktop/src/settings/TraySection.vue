<script setup lang="ts">
	import { useI18n } from 'vue-i18n';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

	const { t } = useI18n();
</script>

<template>
	<SettingsCard :title="t('desktopSettings.tray.title')">
		<p class="m-0 text-sm text-muted">
			{{ t('desktopSettings.tray.text') }}
		</p>
	</SettingsCard>
</template>
