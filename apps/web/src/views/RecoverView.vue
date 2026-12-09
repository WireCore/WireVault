<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Field,
		Input,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import TotpStep from '../components/auth/TotpStep.vue';
	import { errorCode } from '../lib/errors';
	import { reauthenticate } from '../lib/reauth';
	import { useSessionStore } from '../stores/session';
	import { useVaultStore } from '../stores/vault';

	const { t } = useI18n();
	const router = useRouter();
	const session = useSessionStore();
	const vault = useVaultStore();

	const code = ref('');
	const password = ref('');
	const confirm = ref('');
	const loginPassword = ref('');
	const needLogin = ref(false);
	const secondStep = ref(false);
	const error = ref('');
	const done = ref(false);
	const unmarked = ref(false);
	const serverWarning = ref(false);
	const busy = ref(false);

	async function secondStepDone() {
		secondStep.value = false;
		needLogin.value = false;
		await submit();
	}

	async function submit() {
		error.value = '';
		serverWarning.value = false;
		if (password.value !== confirm.value) {
			error.value = t('vault.mismatch');
			return;
		}
		busy.value = true;
		try {
			// Changing the wraps needs a fresh session (403 A-RA): ask for the
			// login password once, sign in again and retry.
			if (needLogin.value) {
				const result = await reauthenticate(
					session.user!.email,
					loginPassword.value
				);
				if (!result) {
					error.value = t('errors.INVALID_EMAIL_OR_PASSWORD');
					return;
				}
				if (result === 'two-factor') {
					secondStep.value = true;
					return;
				}
				needLogin.value = false;
			}
			unmarked.value = !(await vault.recover(code.value, password.value))
				.marked;
			done.value = true;
		} catch (e) {
			const message = (e as Error).message;
			if (errorCode(e) === 'A-RA') needLogin.value = true;
			else if (message === 'KEY_MISMATCH' || message === 'KDF_PARAMS')
				serverWarning.value = true;
			else
				error.value =
					(e as Error).message === 'DECRYPT_FAILED'
						? t('vault.wrongCode')
						: (e as Error).message === 'WEAK_PASSWORD'
							? t('vault.weak')
							: t('errors.generic');
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<AuthLayout
		:title="t('vault.recoverTitle')"
		:subtitle="t('vault.recoverSubtitle')"
	>
		<div v-if="done" class="flex flex-col gap-4">
			<Alert status="success">{{ t('vault.recovered') }}</Alert>
			<Alert v-if="unmarked" status="warn">{{
				t('vault.recoveredUnmarked')
			}}</Alert>
			<Button block @click="router.push({ name: 'home' })">{{
				t('vault.recoveredContinue')
			}}</Button>
		</div>
		<TotpStep
			v-else-if="secondStep"
			@done="secondStepDone"
			@cancel="secondStep = needLogin = false"
		/>
		<form v-else class="flex flex-col gap-4" @submit.prevent="submit">
			<Field :label="t('vault.recoveryCode')">
				<Input v-model="code" autocomplete="off" required />
			</Field>
			<Field :label="t('vault.newMasterPassword')">
				<PasswordInput
					v-model="password"
					autocomplete="new-password"
					required
				/>
			</Field>
			<Field :label="t('vault.masterConfirm')">
				<PasswordInput
					v-model="confirm"
					autocomplete="new-password"
					required
				/>
			</Field>
			<template v-if="needLogin">
				<Alert status="info">{{ t('vault.freshSession') }}</Alert>
				<Field :label="t('auth.loginPassword')">
					<PasswordInput
						v-model="loginPassword"
						autocomplete="current-password"
						required
					/>
				</Field>
			</template>
			<Alert v-if="serverWarning" status="danger">{{
				t('vault.serverMismatch')
			}}</Alert>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Button type="submit" block :loading="busy">{{
				t('vault.recoverSubmit')
			}}</Button>
		</form>
		<template #footer>
			<RouterLink :to="{ name: 'unlock' }">{{
				t('vault.backToUnlock')
			}}</RouterLink>
		</template>
	</AuthLayout>
</template>
