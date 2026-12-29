<script setup lang="ts">
	import { onMounted, ref, useTemplateRef } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { RefreshCw, Trash2 } from '@lucide/vue';
	import { Button, CopyButton } from '@wirecore/wirelayer-vue';
	import GeneratorPanel from '@wirevault/ui/GeneratorPanel.vue';
	import { useGeneratorStore } from '@wirevault/client/stores/generator';
	import AppFrame from '../components/layout/AppFrame.vue';
	import SettingsCard from '../components/settings/SettingsCard.vue';

	const { t, d } = useI18n();
	const items = useItemsStore();
	// Opened first (a reload): the sidebar needs the vaults.
	onMounted(() => {
		if (!items.vaults.length) void items.load().catch(() => {});
	});
	const store = useGeneratorStore();
	const panel = useTemplateRef<{ generate(): Promise<void> }>('panel');
	const result = ref<{ value: string } | null>(null);
	// The value it replaces may be in use already (selected and copied by
	// hand).
	function again() {
		if (result.value) store.add(result.value.value);
		void panel.value?.generate();
	}
</script>

<template>
	<AppFrame>
		<div class="mx-auto flex w-full max-w-[640px] flex-col gap-5">
			<header class="flex flex-col gap-1">
				<h1 class="m-0 text-[26px] font-semibold tracking-tight">
					{{ t('generatorPage.title') }}
				</h1>
				<p class="m-0 text-muted">{{ t('generatorPage.subtitle') }}</p>
			</header>
			<SettingsCard>
				<GeneratorPanel ref="panel" v-model:result="result" usernames />
				<div class="flex flex-wrap justify-end gap-2">
					<Button
						variant="secondary"
						:leading-icon="RefreshCw"
						data-testid="gen-again"
						@click="again"
						>{{ t('editor.generator.again') }}</Button
					>
					<CopyButton
						v-if="result"
						:value="result.value"
						:label="t('generatorPage.copy')"
						data-testid="gen-copy"
						@click="store.add(result.value)"
					/>
				</div>
			</SettingsCard>
			<SettingsCard
				:title="t('generatorPage.history')"
				:hint="t('generatorPage.historyHint')"
			>
				<template v-if="store.history.length" #actions>
					<Button
						variant="text"
						size="sm"
						:leading-icon="Trash2"
						data-testid="gen-history-clear"
						@click="store.clear()"
						>{{ t('generatorPage.clear') }}</Button
					>
				</template>
				<ul
					v-if="store.history.length"
					class="flex flex-col divide-y divide-line"
				>
					<li
						v-for="entry in store.history"
						:key="entry.value"
						class="flex items-center gap-3 py-2"
						data-testid="gen-history"
					>
						<code
							class="min-w-0 flex-1 font-mono text-sm break-all"
							>{{ entry.value }}</code
						>
						<time
							class="shrink-0 text-xs text-muted"
							:datetime="entry.at.toISOString()"
							>{{ d(entry.at, { timeStyle: 'short' }) }}</time
						>
						<CopyButton
							:value="entry.value"
							:label="t('generatorPage.copy')"
							size="sm"
						/>
					</li>
				</ul>
				<p v-else class="m-0 text-sm text-muted">
					{{ t('generatorPage.historyEmpty') }}
				</p>
			</SettingsCard>
		</div>
	</AppFrame>
</template>
