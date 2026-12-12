<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Field,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import {
		reauthenticate,
		reauthenticateWithPasskey,
		signInWithWireCloud,
	} from '../../lib/reauth';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import TotpStep from './TotpStep.vue';

	// The fresh-session step (403 A-RA): the login password, then the second
	// step if the account has one, or a passkey instead. Emits `done` once the
	// session is fresh. `wirecloud` mode: a new sign-in at WireCloud. The page
	// is left, so the vault is locked afterwards: the way back unlocks it and
	// returns to this page (`?to=`); the action is not repeated. The recovery
	// views need no unlock (there is no master password to give): straight
	// back to them.
	const emit = defineEmits<{ done: []; cancel: [] }>();

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const session = useSessionStore();
	// Without WebAuthn in the browser there is no passkey button.
	const webauthn = !!window.PublicKeyCredential;
	const password = ref('');
	const error = ref('');
	const busy = ref(false);
	const secondStep = ref(false);
	// The password step already ended the old session (TOTP step or A-PK):
	// leaving now means signing in anew.
	const signedOut = ref(false);

	async function submit() {
		error.value = '';
		busy.value = true;
		const result = await reauthenticate(
			session.user!.email,
			password.value
		).catch(() => 'error' as const);
		busy.value = false;
		if (result === 'passkey') {
			signedOut.value = true;
			if (!(await withPasskey())) error.value = t('errors.A-PK');
			return;
		}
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
		if (result === 'two-factor') {
			signedOut.value = true;
			secondStep.value = true;
		} else emit('done');
	}

	async function withPasskey() {
		error.value = '';
		busy.value = true;
		const ok = await reauthenticateWithPasskey(session.user!.id).catch(
			() => false
		);
		busy.value = false;
		if (ok === 'foreign') {
			signedOut.value = true;
			await cancel();
			return false;
		}
		if (!ok) {
			error.value = t('passkey.signInFailed');
			return false;
		}
		password.value = '';
		emit('done');
		return true;
	}

	async function withWireCloud() {
		error.value = '';
		busy.value = true;
		const back = ['recover', 'recovery-wait'].includes(String(route.name))
			? route.fullPath
			: router.resolve({ name: 'unlock', query: { to: route.fullPath } })
					.fullPath;
		const result = await signInWithWireCloud(back).catch(() => ({
			error: true,
		}));
		busy.value = false;
		if (result.error) error.value = t('wirecloud.failed');
	}

	async function cancel() {
		if (!signedOut.value) return emit('cancel');
		// Signing out must not fail for a session that is already gone.
		await session.signOut().catch(() => {});
		await router.push({ name: 'login', query: { signedOut: '1' } });
	}
</script>

<template>
	<div
		v-if="session.wirecloud"
		data-testid="reauth-wirecloud"
		class="flex flex-col gap-4"
	>
		<Alert status="info">{{ t('wirecloud.reauthNote') }}</Alert>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<div class="flex flex-wrap gap-2">
			<Button :loading="busy" @click="withWireCloud">{{
				t('wirecloud.reauth')
			}}</Button>
			<Button variant="secondary" @click="emit('cancel')">{{
				t('twoFactor.cancel')
			}}</Button>
		</div>
	</div>
	<TotpStep v-else-if="secondStep" @done="emit('done')" @cancel="cancel" />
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
		<div class="flex flex-wrap gap-2">
			<Button type="submit" :loading="busy">{{
				t('settings.reauth')
			}}</Button>
			<Button
				v-if="webauthn"
				type="button"
				variant="secondary"
				:disabled="busy"
				@click="withPasskey"
				>{{ t('passkey.confirm') }}</Button
			>
			<Button type="button" variant="secondary" @click="cancel">{{
				t('twoFactor.cancel')
			}}</Button>
		</div>
	</form>
</template>
