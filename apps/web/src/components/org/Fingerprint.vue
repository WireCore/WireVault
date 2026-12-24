<script setup lang="ts">
	import { ref, watchEffect } from 'vue';
	import { cryptoApi } from '@wirevault/client/crypto/cryptoApi';
	import { fromB64 } from '@wirevault/client/lib/vaultApi';

	// The file name is fixed by the plan; the rule wants two words.
	defineOptions({ name: 'KeyFingerprint' });

	// The fingerprint of a public key (base64), for comparing out of band.
	const props = defineProps<{ publicKey: string | null }>();
	const text = ref('');

	async function compute(key: string | null) {
		text.value = '';
		if (key) text.value = await cryptoApi.fingerprint(fromB64(key));
	}
	watchEffect(() => void compute(props.publicKey));
</script>

<template>
	<code
		data-testid="fingerprint"
		class="font-mono text-[13px] [overflow-wrap:anywhere]"
		>{{ text || '–' }}</code
	>
</template>
