<script setup lang="ts">
	import { ref, watch } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRoute, useRouter } from 'vue-router';
	import { returnTo } from '../lib/returnTo';
	import {
		Alert,
		Button,
		Field,
		Input,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import { authClient } from '../lib/authClient';
	import { errorCode } from '@wirevault/client/lib/errors';
	import AuthSteps from './AuthSteps.vue';
	import TotpStep from './auth/TotpStep.vue';
	import { useSessionStore } from '@wirevault/client/stores/session';

	// `setup` and `register` create an account (register with an invite
	// token), `login` signs in. All three use the login password.
	const props = withDefaults(
		defineProps<{
			kind: 'setup' | 'register' | 'login';
			inviteToken?: string;
			// An open organisation invitation: sign-up carries it, and after
			// signing in or up the user lands on its page. `email` locks the field.
			orgInvitationId?: string;
			email?: string;
			// The page shows the headings of the second step itself (`step`).
			headings?: boolean;
		}>(),
		{
			inviteToken: undefined,
			orgInvitationId: undefined,
			email: undefined,
			headings: true,
		}
	);
	// Which form is on screen, for the page's own heading.
	const emit = defineEmits<{ step: ['login' | 'totp' | 'backup'] }>();

	const i18n = useI18n();
	const t = i18n.t.bind(i18n);
	const router = useRouter();
	const route = useRoute();
	const session = useSessionStore();

	const email = ref(props.email ?? '');
	const password = ref('');
	const error = ref('');
	const verifyMail = ref(false);
	const busy = ref(false);
	const secondStep = ref(false);
	watch(secondStep, (on) => emit('step', on ? 'totp' : 'login'));

	async function submit() {
		error.value = '';
		busy.value = true;
		try {
			const result =
				props.kind === 'login'
					? await authClient.signIn.email({
							email: email.value,
							password: password.value,
						})
					: await authClient.signUp.email({
							email: email.value,
							password: password.value,
							name: email.value,
							inviteToken: props.inviteToken,
							orgInvitationId: props.orgInvitationId,
						} as Parameters<typeof authClient.signUp.email>[0]);
			if (result.error) {
				const code = errorCode(result.error);
				error.value =
					code && i18n.te(`errors.${code}`)
						? t(`errors.${code}`)
						: t('errors.generic');
				return;
			}
			// Signing in with 2FA has no session until the second step is done.
			if (
				(result.data as { twoFactorRedirect?: boolean } | null)
					?.twoFactorRedirect
			) {
				secondStep.value = true;
				return;
			}
			await finish();
		} catch {
			error.value = t('errors.generic');
		} finally {
			busy.value = false;
		}
	}

	async function finish() {
		busy.value = true;
		try {
			await session.load();
			if (session.user)
				await router.push(
					props.orgInvitationId
						? {
								name: 'org-invite',
								params: { invitationId: props.orgInvitationId },
								// Same page: the guards must still check the keys.
								force: true,
							}
						: (returnTo(route.query) ?? { name: 'home' })
				);
			else verifyMail.value = true;
		} catch {
			error.value = t('errors.generic');
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<TotpStep
		v-if="secondStep"
		:headings="headings"
		@done="finish"
		@cancel="secondStep = false"
		@backup="emit('step', $event ? 'backup' : 'totp')"
	/>
	<form v-else class="flex flex-col gap-4" @submit.prevent="submit">
		<AuthSteps v-if="kind !== 'login'" :current="0" />
		<Field
			:label="t('auth.email')"
			:helper-text="
				kind === 'register' && inviteToken
					? t('auth.inviteEmailNote')
					: undefined
			"
		>
			<Input
				v-model="email"
				type="email"
				autocomplete="username"
				:disabled="!!props.email"
				required
			/>
		</Field>
		<Field
			:label="t('auth.loginPassword')"
			:helper-text="
				kind === 'setup' ? t('auth.loginPasswordNote') : undefined
			"
		>
			<PasswordInput
				v-model="password"
				:autocomplete="
					kind === 'login' ? 'current-password' : 'new-password'
				"
				required
			/>
		</Field>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<Alert v-if="verifyMail" status="success">{{
			t('auth.verifyMail')
		}}</Alert>
		<Button type="submit" size="lg" block :loading="busy">{{
			t(`auth.${kind}Submit`)
		}}</Button>
	</form>
</template>
