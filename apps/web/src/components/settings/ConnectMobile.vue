<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Button, QrCode } from '@wirecore/wirelayer-vue';

	// Only the address of this server: no token, no code. The app connects
	// through the web app's own page afterwards.
	const { t } = useI18n();
	const shown = ref(false);
	const origin = window.location.origin;
</script>

<template>
	<section data-testid="connect-mobile-settings" class="flex flex-col gap-4">
		<h2 class="text-lg font-semibold">{{ t('mobileSettings.title') }}</h2>
		<p>{{ t('mobileSettings.hint') }}</p>
		<div>
			<Button
				variant="secondary"
				data-testid="mobile-qr-toggle"
				:aria-pressed="shown"
				@click="shown = !shown"
				>{{
					shown ? t('mobileSettings.hide') : t('mobileSettings.show')
				}}</Button
			>
		</div>
		<QrCode
			v-if="shown"
			:value="origin"
			:label="t('mobileSettings.qrLabel')"
		/>
	</section>
</template>
