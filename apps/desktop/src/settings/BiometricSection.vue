<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Field,
		PasswordInput,
		Switch,
	} from '@wirecore/wirelayer-vue';
	import {
		biometric,
		disableBiometric,
		enableBiometric,
	} from '../biometric/biometric';
	import SettingsCard from '@web/components/settings/SettingsCard.vue';

	// "Windows Hello", only where Rust says it is there (not on Linux or
	// macOS). Switching on asks for the master password first.
	const { t } = useI18n();
	const asking = ref(false);
	const password = ref('');
	const busy = ref(false);
	const error = ref('');

	async function toggle(on: boolean) {
		error.value = '';
		if (on) {
			asking.value = true;
			return;
		}
		asking.value = false;
		await disableBiometric().catch(() => (error.value = 'failed'));
	}

	async function confirm() {
		error.value = '';
		busy.value = true;
		try {
			await enableBiometric(password.value);
			asking.value = false;
		} catch (e) {
			const code = e instanceof Error ? e.message : String(e);
			error.value =
				code === 'DECRYPT_FAILED' || code === 'canceled'
					? code
					: 'failed';
		} finally {
			password.value = '';
			busy.value = false;
		}
	}
</script>

<template>
	<SettingsCard
		v-if="biometric.available"
		data-testid="biometric-section"
		:title="t('desktopSettings.biometric.title')"
		:hint="t('desktopSettings.biometric.hint')"
	>
		<p class="m-0 text-sm text-muted">
			{{ t('desktopSettings.biometric.text') }}
		</p>
		<Switch
			:checked="biometric.enabled || asking"
			data-testid="biometric-enabled"
			@update:checked="toggle"
			>{{ t('desktopSettings.biometric.enable') }}</Switch
		>
		<form
			v-if="asking && !biometric.enabled"
			class="flex flex-col gap-3"
			data-testid="biometric-confirm"
			@submit.prevent="confirm"
		>
			<Field :label="t('vault.masterPassword')">
				<PasswordInput
					v-model="password"
					autocomplete="current-password"
					required
				/>
			</Field>
			<div class="flex gap-2">
				<Button type="submit" :loading="busy">{{
					t('desktopSettings.biometric.confirm')
				}}</Button>
				<Button
					type="button"
					variant="secondary"
					@click="asking = false"
					>{{ t('desktopSettings.biometric.cancel') }}</Button
				>
			</div>
		</form>
		<Alert v-if="error" status="danger" data-testid="biometric-error">{{
			t(`desktopSettings.biometric.errors.${error}`)
		}}</Alert>
	</SettingsCard>
</template>
