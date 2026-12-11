<script setup lang="ts">
	import { computed, ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		Field,
		Input,
		PasswordInput,
		QrCode,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../../lib/authClient';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import BackupCodes from './BackupCodes.vue';
	import ReauthPrompt from './ReauthPrompt.vue';

	const { t } = useI18n();
	const session = useSessionStore();

	type Mode = 'enable' | 'disable' | 'codes';
	const mode = ref<Mode | null>(null);
	const password = ref('');
	const uri = ref('');
	const code = ref('');
	// Held back until the first code is confirmed, then shown once.
	const codes = ref<string[]>([]);
	const showCodes = ref(false);
	// True while backup codes are on screen and not yet confirmed.
	const emit = defineEmits<{ codes: [shown: boolean] }>();
	watch(showCodes, (shown) => emit('codes', shown));
	const error = ref('');
	const busy = ref(false);
	// New backup codes and turning off need a fresh session (403 A-RA): the
	// step waits for the new sign-in and runs again with the same password.
	const reauth = ref(false);

	const enabled = computed(() => !!session.user?.twoFactorEnabled);
	// The secret in blocks of four, for typing it in by hand.
	const secret = computed(() =>
		(new URL(uri.value).searchParams.get('secret') ?? '')
			.match(/.{1,4}/g)
			?.join(' ')
	);

	function reset() {
		mode.value = null;
		password.value = code.value = uri.value = error.value = '';
	}

	// Abandons a half-done setup: the held-back backup codes go, too.
	function cancel() {
		reset();
		codes.value = [];
	}

	function fail(result: {
		error: { status?: number; code?: string } | null;
	}) {
		const code = errorCode(result.error);
		if (code === 'A-RA') {
			reauth.value = true;
			return;
		}
		error.value =
			result.error?.status === 429
				? t('twoFactor.rateLimited')
				: code === 'INVALID_PASSWORD'
					? t('twoFactor.wrongPassword')
					: code === 'A-2FL'
						? t('passkey.last')
						: t('errors.generic');
	}

	function reauthDone() {
		reauth.value = false;
		return submitPassword();
	}

	function reauthCancelled() {
		reauth.value = false;
		cancel();
	}

	async function guarded(action: () => Promise<void>) {
		error.value = '';
		busy.value = true;
		try {
			await action();
		} catch {
			error.value = t('errors.generic');
		} finally {
			busy.value = false;
		}
	}

	const submitPassword = () =>
		guarded(async () => {
			const body = { password: password.value };
			if (mode.value === 'enable') {
				const { data, error: e } =
					await authClient.twoFactor.enable(body);
				if (e || data?.method !== 'totp') return fail({ error: e });
				uri.value = data.totpURI;
				codes.value = data.backupCodes;
				password.value = '';
			} else if (mode.value === 'disable') {
				const { error: e } = await authClient.twoFactor.disable(body);
				if (e) return fail({ error: e });
				await session.load();
				reset();
			} else {
				const { data, error: e } =
					await authClient.twoFactor.generateBackupCodes(body);
				if (e || !data) return fail({ error: e });
				codes.value = data.backupCodes;
				showCodes.value = true;
				reset();
			}
		});

	const confirmCode = () =>
		guarded(async () => {
			const { error: e } = await authClient.twoFactor.verifyTotp({
				code: code.value.trim(),
			});
			if (e) {
				error.value =
					e.status === 429
						? t('twoFactor.rateLimited')
						: t('twoFactor.invalidCode');
				return;
			}
			// Before the reload: the codes must be on screen as soon as the
			// account counts as having 2FA.
			showCodes.value = true;
			await session.load();
			reset();
		});

	function codesDone() {
		showCodes.value = false;
		codes.value = [];
	}
</script>

<template>
	<section data-testid="two-factor" class="flex flex-col gap-4">
		<h2 class="text-lg font-semibold">{{ t('twoFactor.title') }}</h2>
		<p>{{ t('twoFactor.intro') }}</p>

		<BackupCodes v-if="showCodes" :codes="codes" @done="codesDone" />

		<template v-else>
			<p>{{ enabled ? t('twoFactor.on') : t('twoFactor.off') }}</p>
			<Alert v-if="error" status="danger">{{ error }}</Alert>

			<ReauthPrompt
				v-if="reauth"
				@done="reauthDone"
				@cancel="reauthCancelled"
			/>
			<form
				v-else-if="uri"
				class="flex flex-col gap-4"
				@submit.prevent="confirmCode"
			>
				<p>{{ t('twoFactor.scan') }}</p>
				<QrCode :value="uri" :label="t('twoFactor.qrLabel')" />
				<p>
					{{ t('twoFactor.secretLabel') }}:
					<code class="font-mono">{{ secret }}</code>
				</p>
				<Field :label="t('twoFactor.confirmCode')">
					<Input
						v-model="code"
						inputmode="numeric"
						autocomplete="one-time-code"
						required
					/>
				</Field>
				<div class="flex gap-2">
					<Button type="submit" :loading="busy">{{
						t('twoFactor.confirmSubmit')
					}}</Button>
					<Button type="button" variant="secondary" @click="cancel">{{
						t('twoFactor.cancel')
					}}</Button>
				</div>
			</form>

			<form
				v-else-if="mode"
				class="flex flex-col gap-4"
				@submit.prevent="submitPassword"
			>
				<Alert status="info">{{ t('twoFactor.passwordNote') }}</Alert>
				<Field :label="t('auth.loginPassword')">
					<PasswordInput
						v-model="password"
						autocomplete="current-password"
						required
					/>
				</Field>
				<div class="flex gap-2">
					<Button type="submit" :loading="busy">{{
						t('twoFactor.confirmPassword')
					}}</Button>
					<Button type="button" variant="secondary" @click="cancel">{{
						t('twoFactor.cancel')
					}}</Button>
				</div>
			</form>

			<div v-else class="flex gap-2">
				<Button v-if="!enabled" @click="mode = 'enable'">{{
					t('twoFactor.enable')
				}}</Button>
				<template v-else>
					<Button variant="secondary" @click="mode = 'codes'">{{
						t('twoFactor.newCodes')
					}}</Button>
					<Button variant="secondary" @click="mode = 'disable'">{{
						t('twoFactor.disable')
					}}</Button>
				</template>
			</div>
		</template>
	</section>
</template>
