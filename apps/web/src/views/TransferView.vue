<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';
	import SettingsFrame from '../components/settings/SettingsFrame.vue';
	import ExportPanel from '../components/transfer/ExportPanel.vue';
	import ImportWizard from '../components/transfer/ImportWizard.vue';
	import { useItemsStore } from '@wirevault/client/stores/items';

	const { t } = useI18n();
	const items = useItemsStore();
	const ready = ref(false);
	const failed = ref(false);

	onMounted(async () => {
		try {
			// Opened directly (reload): the items are not decrypted yet.
			if (!items.vaults.length) await items.load();
			ready.value = true;
		} catch {
			failed.value = true;
		}
	});
</script>

<template>
	<SettingsFrame current="transfer">
		<Alert v-if="failed" status="danger">{{
			t('transfer.loadFailed')
		}}</Alert>
		<template v-if="ready">
			<SettingsCard><ImportWizard /></SettingsCard>
			<SettingsCard><ExportPanel /></SettingsCard>
		</template>
	</SettingsFrame>
</template>
