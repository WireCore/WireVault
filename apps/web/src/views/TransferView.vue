<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert } from '@wirecore/wirelayer-vue';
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
	<main class="mx-auto flex max-w-3xl flex-col gap-8 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{{ t('transfer.title') }}</h1>
			<RouterLink :to="{ name: 'home' }">{{
				t('transfer.back')
			}}</RouterLink>
		</header>
		<Alert v-if="failed" status="danger">{{
			t('transfer.loadFailed')
		}}</Alert>
		<template v-if="ready">
			<ExportPanel />
			<ImportWizard />
		</template>
	</main>
</template>
