<script setup lang="ts">
	import { ref, useTemplateRef, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { RefreshCw } from '@lucide/vue';
	import { Button, Dialog, DialogContent } from '@wirecore/wirelayer-vue';
	import { useGeneratorStore } from '@wirevault/client/stores/generator';
	import GeneratorPanel from './GeneratorPanel.vue';

	const open = defineModel<boolean>('open', { required: true });
	const emit = defineEmits<{ apply: [value: string] }>();
	const { t } = useI18n();
	const history = useGeneratorStore();
	const panel = useTemplateRef('panel');
	const result = ref<{ value: string } | null>(null);
	watch(open, (now) => {
		if (!now) result.value = null;
	});

	function apply() {
		if (!result.value) return;
		history.add(result.value.value);
		emit('apply', result.value.value);
		open.value = false;
	}
</script>

<template>
	<Dialog v-model:open="open">
		<DialogContent :title="t('editor.generator.title')">
			<GeneratorPanel ref="panel" v-model:result="result" />
			<template #footer>
				<Button
					variant="text"
					:leading-icon="RefreshCw"
					@click="panel?.generate()"
					>{{ t('editor.generator.again') }}</Button
				>
				<Button
					data-testid="gen-apply"
					:disabled="!result"
					@click="apply"
					>{{ t('editor.generator.apply') }}</Button
				>
			</template>
		</DialogContent>
	</Dialog>
</template>
