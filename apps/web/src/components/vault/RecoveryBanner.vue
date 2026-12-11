<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { useRecoveryStore } from '@wirevault/client/stores/recovery';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useErrorText } from '@wirevault/ui/errorText';

	// Unlocked with the active key while a recovery key waits: whoever asked
	// for it knows the login password, so the owner may cancel it.
	const { t } = useI18n();
	const errorText = useErrorText();
	const vault = useVaultStore();
	const recovery = useRecoveryStore();
	const busy = ref(false);
	const error = ref('');

	async function cancel() {
		error.value = '';
		busy.value = true;
		try {
			await recovery.cancelPending();
		} catch (e) {
			error.value = errorText(e);
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<Alert
		v-if="vault.status === 'unlocked' && recovery.pending"
		status="warn"
		data-testid="recovery-banner"
	>
		<p>{{ t('recovery.banner') }}</p>
		<Button variant="secondary" :loading="busy" @click="cancel">{{
			t('recovery.cancel')
		}}</Button>
		<p v-if="error">{{ error }}</p>
	</Alert>
</template>
