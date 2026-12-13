<script setup lang="ts">
	import { useI18n } from 'vue-i18n';

	const { t } = useI18n();
</script>

<template>
	<section class="flex flex-col gap-3">
		<h2 class="text-lg font-semibold">
			{{ t('desktopSettings.tray.title') }}
		</h2>
		<p>{{ t('desktopSettings.tray.text') }}</p>
	</section>
</template>
