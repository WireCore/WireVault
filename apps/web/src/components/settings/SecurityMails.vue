<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Checkbox } from '@wirecore/wirelayer-vue';
	import {
		getSecurityMails,
		setSecurityMails,
		type SecurityMailSettings,
	} from '@wirevault/client/lib/auditApi';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { useErrorText } from '@wirevault/ui/errorText';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';

	const { t } = useI18n();
	const errorText = useErrorText();
	const settings = ref<SecurityMailSettings | null>(null);
	const error = ref('');
	// Switching off needs a fresh sign-in (403 A-RA): the change runs again
	// after it.
	const pending = ref<(() => Promise<SecurityMailSettings>) | null>(null);

	async function load(
		action: () => Promise<SecurityMailSettings>,
		retry = false
	) {
		error.value = '';
		pending.value = null;
		try {
			settings.value = await action();
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) pending.value = action;
			else error.value = errorText(e);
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
		<ReauthPrompt
			v-if="pending"
			@done="load(pending!, true)"
			@cancel="pending = null"
		/>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
	</section>
</template>
