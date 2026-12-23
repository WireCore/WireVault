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
	import AuthLayout from '../components/AuthLayout.vue';
	import { authClient } from '../lib/authClient';
	import { errorCode } from '@wirevault/client/lib/errors';

	const i18n = useI18n();
	const t = i18n.t.bind(i18n);
	const route = useRoute();
	const router = useRouter();

	const password = ref('');
	const confirm = ref('');
	const error = ref('');
	const done = ref(false);
	const busy = ref(false);

	async function submit() {
		error.value = '';
		if (password.value !== confirm.value) {
			error.value = t('vault.mismatch');
			return;
		}
		busy.value = true;
		try {
			const result = await authClient.resetPassword({
				newPassword: password.value,
				token: String(route.params.token),
			});
			if (result.error) {
				const code = errorCode(result.error);
				error.value =
					code === 'INVALID_TOKEN'
						? t('reset.invalid')
						: code === 'PASSWORD_TOO_SHORT' ||
							  code === 'PASSWORD_TOO_LONG'
							? t(`errors.${code}`)
							: t('errors.generic');
			} else done.value = true;
		} catch {
			error.value = t('errors.generic');
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<AuthLayout :title="t('reset.title')" :subtitle="t('reset.subtitle')">
		<div v-if="done" class="flex flex-col gap-4">
			<Alert status="success">{{ t('reset.done') }}</Alert>
			<Button size="lg" block @click="router.push({ name: 'login' })">{{
				t('reset.toLogin')
			}}</Button>
		</div>
		<form v-else class="flex flex-col gap-4" @submit.prevent="submit">
			<Field :label="t('reset.newPassword')">
				<PasswordInput
					v-model="password"
					autocomplete="new-password"
					required
				/>
			</Field>
			<Field :label="t('reset.confirm')">
				<PasswordInput
					v-model="confirm"
					autocomplete="new-password"
					required
				/>
			</Field>
			<Alert status="info" :title="t('reset.hintTitle')">{{
				t('reset.hint')
			}}</Alert>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Button type="submit" size="lg" block :loading="busy">{{
				t('reset.submit')
			}}</Button>
		</form>
	</AuthLayout>
</template>
