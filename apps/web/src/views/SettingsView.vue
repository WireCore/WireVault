<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Field,
		Input,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import PasskeySettings from '../components/auth/PasskeySettings.vue';
	import TotpStep from '../components/auth/TotpStep.vue';
	import TwoFactorSettings from '../components/auth/TwoFactorSettings.vue';
	import { errorCode } from '../lib/errors';
	import { reauthenticate } from '../lib/reauth';
	import { useSessionStore } from '../stores/session';
	import {
		autoLockMinutes,
		setAutoLockMinutes,
		useVaultStore,
	} from '../stores/vault';

	const { t, locale } = useI18n();
	const router = useRouter();
	const session = useSessionStore();
	const vault = useVaultStore();

	const password = ref('');
	const confirm = ref('');
	const loginPassword = ref('');
	const minutes = ref(String(autoLockMinutes()));
	const error = ref('');
	const info = ref('');
	const busy = ref(false);
	// Set when the server wants a fresh session (403 A-RA): the action waits
	// for the login password and runs once more.
	const pending = ref<(() => Promise<void>) | null>(null);
	// The login needs the second step (TOTP or backup code) before the retry.
	const secondStep = ref(false);

	async function run(action: () => Promise<void>, retry = false) {
		error.value = '';
		info.value = '';
		busy.value = true;
		try {
			await action();
			pending.value = null;
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) pending.value = action;
			else {
				pending.value = null;
				error.value =
					(e as Error).message === 'WEAK_PASSWORD'
						? t('vault.weak')
						: (e as Error).message === 'RECOVERY_NOT_SAVED'
							? t('vault.recoveryNotSaved')
							: t('errors.generic');
			}
		} finally {
			busy.value = false;
		}
	}

	async function changeMaster() {
		if (password.value !== confirm.value) {
			error.value = t('vault.mismatch');
			return;
		}
		await run(async () => {
			await vault.changeMasterPassword(password.value);
			password.value = confirm.value = '';
			info.value = t('settings.masterChanged');
		});
	}

	const newCodes = () =>
		run(async () => {
			// A lost upload that the server did not store: the old codes stay.
			await vault.regenerateRecoveryCodes().catch((e) => {
				throw e instanceof TypeError
					? new Error('RECOVERY_NOT_SAVED')
					: e;
			});
			await router.push({ name: 'recovery-codes' });
		});

	async function confirmLogin() {
		const action = pending.value;
		if (!action) return;
		busy.value = true;
		const result = await reauthenticate(
			session.user!.email,
			loginPassword.value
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
		loginPassword.value = '';
		if (result === 'two-factor') {
			secondStep.value = true;
			return;
		}
		await run(action, true);
	}

	function abandonReauth() {
		secondStep.value = false;
		pending.value = null;
	}

	async function secondStepDone() {
		secondStep.value = false;
		if (pending.value) await run(pending.value, true);
	}

	watch(minutes, (value) => {
		if (Number.isFinite(Number(value)) && Number(value) > 0)
			setAutoLockMinutes(Number(value));
	});

	function setLanguage(code: 'en' | 'de') {
		locale.value = code;
		localStorage.setItem('wirevault.locale', code);
	}

	async function signOut() {
		await session.signOut();
		await router.push({ name: 'login' });
	}
</script>

<template>
	<main class="mx-auto flex max-w-xl flex-col gap-8 p-6">
		<header class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{{ t('settings.title') }}</h1>
			<p>{{ t('settings.subtitle', { email: session.user?.email }) }}</p>
		</header>

		<Alert v-if="info" status="success">{{ info }}</Alert>
		<Alert v-if="error" status="danger">{{ error }}</Alert>

		<TotpStep
			v-if="pending && secondStep"
			@done="secondStepDone"
			@cancel="abandonReauth"
		/>
		<form
			v-else-if="pending"
			data-testid="reauth-form"
			class="flex flex-col gap-4"
			@submit.prevent="confirmLogin"
		>
			<Alert status="info">{{ t('vault.freshSession') }}</Alert>
			<Field :label="t('auth.loginPassword')">
				<PasswordInput
					v-model="loginPassword"
					autocomplete="current-password"
					required
				/>
			</Field>
			<Button type="submit" :loading="busy">{{
				t('settings.reauth')
			}}</Button>
		</form>

		<form
			data-testid="master-form"
			class="flex flex-col gap-4"
			@submit.prevent="changeMaster"
		>
			<h2 class="text-lg font-semibold">
				{{ t('settings.masterTitle') }}
			</h2>
			<Alert status="info">{{ t('settings.masterNote') }}</Alert>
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
			<Button type="submit" :loading="busy">{{
				t('settings.changeMaster')
			}}</Button>
		</form>

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">
				{{ t('settings.codesTitle') }}
			</h2>
			<p>{{ t('settings.codesNote') }}</p>
			<Button variant="secondary" :loading="busy" @click="newCodes">{{
				t('settings.newCodes')
			}}</Button>
		</section>

		<TwoFactorSettings />

		<PasskeySettings />

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">
				{{ t('settings.autoLockTitle') }}
			</h2>
			<Field :label="t('settings.autoLockLabel')">
				<Input v-model="minutes" type="number" min="1" max="240" />
			</Field>
		</section>

		<section class="flex flex-col gap-4">
			<h2 class="text-lg font-semibold">
				{{ t('settings.languageTitle') }}
			</h2>
			<div class="flex gap-2">
				<Button
					variant="secondary"
					:aria-pressed="locale === 'en'"
					@click="setLanguage('en')"
					>English</Button
				>
				<Button
					variant="secondary"
					:aria-pressed="locale === 'de'"
					@click="setLanguage('de')"
					>Deutsch</Button
				>
			</div>
		</section>

		<footer class="flex gap-2">
			<Button
				variant="secondary"
				@click="router.push({ name: 'home' })"
				>{{ t('settings.back') }}</Button
			>
			<Button variant="secondary" @click="vault.lock()">{{
				t('settings.lock')
			}}</Button>
			<Button variant="secondary" @click="signOut">{{
				t('settings.signOut')
			}}</Button>
		</footer>
	</main>
</template>
