<script setup lang="ts">
	import { onBeforeUnmount, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, Checkbox, Field } from '@wirecore/wirelayer-vue';

	// Backup codes for the sign-in (not the vault recovery codes). Shown once.
	const props = defineProps<{ codes: string[] }>();
	const emit = defineEmits<{ done: [] }>();

	const { t } = useI18n();
	const saved = ref<boolean | 'indeterminate'>(false);

	// The codes are shown once: warn before a reload or tab close loses them.
	const warn = (event: BeforeUnloadEvent) => event.preventDefault();
	onMounted(() => window.addEventListener('beforeunload', warn));
	onBeforeUnmount(() => window.removeEventListener('beforeunload', warn));

	function download() {
		const url = URL.createObjectURL(
			new Blob([props.codes.join('\n') + '\n'], { type: 'text/plain' })
		);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'wirevault-login-backup-codes.txt';
		link.click();
		// Firefox can cancel the download if the URL dies right after the click.
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	const copy = () => navigator.clipboard.writeText(props.codes.join('\n'));
</script>

<template>
	<div class="flex flex-col gap-4">
		<h3 class="text-lg font-semibold">{{ t('twoFactor.codesTitle') }}</h3>
		<Alert status="warn">{{ t('twoFactor.codesNote') }}</Alert>
		<ul class="grid grid-cols-1 gap-1 font-mono">
			<li v-for="code in codes" :key="code">{{ code }}</li>
		</ul>
		<div class="flex gap-2">
			<Button variant="secondary" @click="download">{{
				t('twoFactor.codesDownload')
			}}</Button>
			<Button variant="secondary" @click="copy">{{
				t('twoFactor.codesCopy')
			}}</Button>
		</div>
		<Field :label="t('twoFactor.codesSaved')">
			<Checkbox v-model:checked="saved" />
		</Field>
		<Button :disabled="saved !== true" @click="emit('done')">{{
			t('twoFactor.codesDone')
		}}</Button>
	</div>
</template>
