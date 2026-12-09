<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Field,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import { reauthenticate } from '../../lib/reauth';
	import { useSessionStore } from '../../stores/session';
	import TotpStep from './TotpStep.vue';

	// The fresh-session step (403 A-RA): the login password, then the second
	// step if the account has one. Emits `done` once the session is fresh.
	const emit = defineEmits<{ done: []; cancel: [] }>();

	const { t } = useI18n();
	const session = useSessionStore();
	const password = ref('');
	const error = ref('');
	const busy = ref(false);
	const secondStep = ref(false);

	async function submit() {
		error.value = '';
		busy.value = true;
		const result = await reauthenticate(
			session.user!.email,
			password.value
		).catch(() => 'error' as const);
		busy.value = false;
		if (result !== true && result !== 'two-factor') {
			error.value =
				result === false
					? t('errors.INVALID_EMAIL_OR_PASSWORD')
					: result === 'rate-limited'
						? t('twoFactor.rateLimited')
						: t('errors.generic');
			return;
		}
		password.value = '';
		if (result === 'two-factor') secondStep.value = true;
		else emit('done');
	}
</script>

<template>
	<TotpStep v-if="secondStep" @done="emit('done')" @cancel="emit('cancel')" />
	<form
		v-else
		data-testid="reauth-form"
		class="flex flex-col gap-4"
		@submit.prevent="submit"
	>
		<Alert status="info">{{ t('vault.freshSession') }}</Alert>
		<Field :label="t('auth.loginPassword')">
			<PasswordInput
				v-model="password"
				autocomplete="current-password"
				required
			/>
		</Field>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<div class="flex gap-2">
			<Button type="submit" :loading="busy">{{
				t('settings.reauth')
			}}</Button>
			<Button type="button" variant="secondary" @click="emit('cancel')">{{
				t('twoFactor.cancel')
			}}</Button>
		</div>
	</form>
</template>
