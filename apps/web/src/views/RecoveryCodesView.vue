<script setup lang="ts">
	import { onBeforeUnmount, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button, Checkbox, Field } from '@wirecore/wirelayer-vue';
	import { Copy, Download } from '@lucide/vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import AuthSteps from '../components/AuthSteps.vue';
	import { returnTo } from '../lib/returnTo';
	import { useVaultStore } from '@wirevault/client/stores/vault';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const vault = useVaultStore();

	// Copied once: the store forgets the codes when the user continues.
	const codes = [...vault.recoveryCodes];
	const saved = ref<boolean | 'indeterminate'>(false);

	// The codes are shown once: warn before a reload or tab close loses them.
	const warn = (event: BeforeUnloadEvent) => {
		if (vault.recoveryCodes.length) event.preventDefault();
	};
	onMounted(() => window.addEventListener('beforeunload', warn));
	onBeforeUnmount(() => window.removeEventListener('beforeunload', warn));

	function download() {
		const url = URL.createObjectURL(
			new Blob([codes.join('\n') + '\n'], { type: 'text/plain' })
		);
		const link = document.createElement('a');
		link.href = url;
		link.download = 'wirevault-recovery-codes.txt';
		link.click();
		// Firefox can cancel the download if the URL dies right after the click.
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	const copy = () => navigator.clipboard.writeText(codes.join('\n'));

	async function next() {
		vault.acknowledgeCodes();
		await router.push(returnTo(route.query) ?? { name: 'home' });
	}
</script>

<template>
	<AuthLayout
		:width="460"
		:title="t('vault.codesTitle')"
		:subtitle="t('vault.codesSubtitle')"
	>
		<div class="flex flex-col gap-4">
			<AuthSteps :current="2" />
			<ul
				class="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-2 rounded-xl border border-line bg-bg-2 p-4 font-mono text-[13px]"
			>
				<li v-for="code in codes" :key="code">{{ code }}</li>
			</ul>
			<div class="flex gap-2">
				<Button
					variant="secondary"
					:leading-icon="Download"
					@click="download"
					>{{ t('vault.codesDownload') }}</Button
				>
				<Button
					variant="secondary"
					:leading-icon="Copy"
					@click="copy"
					>{{ t('vault.codesCopy') }}</Button
				>
			</div>
			<Alert status="warn" :title="t('vault.codesWarningTitle')">{{
				t('vault.codesWarning')
			}}</Alert>
			<Field :label="t('vault.codesSaved')">
				<Checkbox v-model:checked="saved" />
			</Field>
			<Button size="lg" :disabled="saved !== true" block @click="next">{{
				t('vault.codesContinue')
			}}</Button>
		</div>
	</AuthLayout>
</template>
