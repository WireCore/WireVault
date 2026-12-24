<script setup lang="ts">
	import { computed, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { QrCode as QrIcon } from '@lucide/vue';
	import { Button, QrCode } from '@wirecore/wirelayer-vue';
	import type { ItemJs } from '@wirevault/core-wasm';
	import { str } from '@wirevault/ui/itemText';
	import { wifiPayload } from './wifiQr';

	// The code holds the password: drawn locally, and only after a click.
	const props = defineProps<{ item: ItemJs }>();
	const { t } = useI18n();
	const shown = ref(false);
	const text = (id: string) =>
		str(
			props.item.sections
				.flatMap((s) => s.fields)
				.find((f) => f.id === id)
		);
	const payload = computed(() =>
		wifiPayload(text('ssid'), text('password'), text('security'))
	);
</script>

<template>
	<section v-if="text('ssid')" class="flex flex-col gap-2">
		<Button
			variant="outline"
			size="sm"
			:leading-icon="QrIcon"
			class="self-start"
			data-testid="wifi-qr-toggle"
			:aria-pressed="shown"
			@click="shown = !shown"
			>{{ shown ? t('wifi.hideQr') : t('wifi.showQr') }}</Button
		>
		<QrCode v-if="shown" :value="payload" :label="t('wifi.qrLabel')" />
	</section>
</template>
