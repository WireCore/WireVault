<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Checkbox } from '@wirecore/wirelayer-vue';
	import {
		getSecurityMails,
		setSecurityMails,
		type SecurityMailSettings,
	} from '@wirevault/client/lib/auditApi';
	import { useErrorText } from '@wirevault/ui/errorText';

	const { t } = useI18n();
	const errorText = useErrorText();
	const settings = ref<SecurityMailSettings | null>(null);
	const error = ref('');

	async function load(action: () => Promise<SecurityMailSettings>) {
		error.value = '';
		try {
			settings.value = await action();
		} catch (e) {
			error.value = errorText(e);
		}
	}

	onMounted(() => load(getSecurityMails));
	const change = (patch: Partial<SecurityMailSettings>) =>
		load(() => setSecurityMails(patch));
</script>

<template>
	<section class="flex flex-col gap-3" data-testid="security-mails">
		<h2 class="text-lg font-semibold">{{ t('securityMails.title') }}</h2>
		<p>{{ t('securityMails.hint') }}</p>
		<Checkbox
			v-if="settings"
			:checked="settings.newDevice"
			data-testid="security-mail-new-device"
			@update:checked="change({ newDevice: !!$event })"
			>{{ t('securityMails.newDevice') }}</Checkbox
		>
		<Checkbox
			v-if="settings"
			:checked="settings.export"
			data-testid="security-mail-export"
			@update:checked="change({ export: !!$event })"
			>{{ t('securityMails.export') }}</Checkbox
		>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
	</section>
</template>
