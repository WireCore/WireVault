<script lang="ts" setup>
	// SPIKE (phase 0): throwaway passkey experiment, rebuilt in phase 3
	import { ref, onMounted } from 'vue';
	import { storage } from 'wxt/utils/storage';
	import type { StoredPasskey } from '@@/utils/webauthn';

	const passkeys = ref<StoredPasskey[]>([]);

	onMounted(async () => {
		passkeys.value =
			(await storage.getItem<StoredPasskey[]>('local:passkeys')) ?? [];
	});
</script>

<template>
	<div class="w-80 p-4">
		<h1 class="mb-2 text-lg font-semibold">WireVault passkeys (spike)</h1>
		<p v-if="!passkeys.length" class="text-sm text-gray-500">
			No passkeys stored.
		</p>
		<ul v-else class="space-y-1 text-sm">
			<li v-for="p in passkeys" :key="p.credentialId">
				<span class="font-medium">{{ p.rpId }}</span> – {{ p.userName }}
			</li>
		</ul>
	</div>
</template>
