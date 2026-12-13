<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { Alert, Button } from '@wirecore/wirelayer-vue';
	import { returnTo } from '@web/lib/returnTo';
	import { biometric, unlockWithHello } from './biometric';

	// Below the password form of the unlock page (`AppHost.unlockExtra`).
	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const busy = ref(false);

	async function unlock() {
		busy.value = true;
		try {
			if (await unlockWithHello())
				await router.push(returnTo(route.query) ?? { name: 'home' });
		} catch {
			biometric.notice = 'failed';
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<div class="mt-4 flex flex-col gap-3">
		<Alert
			v-if="biometric.notice"
			:status="biometric.notice === 'failed' ? 'danger' : 'warn'"
			data-testid="hello-notice"
			>{{ t(`biometric.notice.${biometric.notice}`) }}</Alert
		>
		<Button
			v-if="biometric.available && biometric.enabled"
			variant="secondary"
			block
			:loading="busy"
			data-testid="hello-unlock"
			@click="unlock"
			>{{ t('biometric.unlock') }}</Button
		>
	</div>
</template>
