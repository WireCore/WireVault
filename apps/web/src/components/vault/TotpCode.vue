<script setup lang="ts">
	import { onBeforeUnmount, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { CopyButton } from '@wirecore/wirelayer-vue';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';

	const props = defineProps<{ secret: string; label: string }>();
	const emit = defineEmits<{ copied: [] }>();
	const { t } = useI18n();

	const code = ref('');
	const remaining = ref(0);
	const invalid = ref(false);
	let timer: ReturnType<typeof setInterval> | undefined;

	async function refresh() {
		try {
			const next = await cryptoApi.totpCode(
				props.secret,
				Math.floor(Date.now() / 1000)
			);
			code.value = next.code;
			remaining.value = next.remaining;
			invalid.value = false;
		} catch {
			invalid.value = true;
			code.value = '';
		}
	}

	// One worker call per period; in between the countdown runs here.
	onMounted(async () => {
		await refresh();
		timer = setInterval(() => {
			if (invalid.value) return;
			if (--remaining.value <= 0) void refresh();
		}, 1000);
	});
	onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
	<p v-if="invalid">{{ t('vault.totpInvalid') }}</p>
	<div v-else-if="code" class="flex items-center gap-3">
		<span class="font-mono text-lg">{{ code }}</span>
		<span class="text-sm">{{
			t('vault.totpRemaining', { seconds: remaining })
		}}</span>
		<CopyButton
			:value="code"
			:label="t('vault.copy', { label })"
			@click="emit('copied')"
		/>
	</div>
</template>
