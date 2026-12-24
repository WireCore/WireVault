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
	import AuthSteps from '../components/AuthSteps.vue';
	import { useVaultStore } from '@wirevault/client/stores/vault';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const vault = useVaultStore();

	const password = ref('');
	const confirm = ref('');
	const error = ref('');
	const busy = ref(false);

	async function submit() {
		error.value = '';
		if (password.value !== confirm.value) {
			error.value = t('vault.mismatch');
			return;
		}
		busy.value = true;
		try {
			await vault.setup(password.value);
			await router.push({
				name: vault.recoveryCodes.length ? 'recovery-codes' : 'unlock',
				query: route.query,
			});
		} catch (e) {
			error.value =
				(e as Error).message === 'WEAK_PASSWORD'
					? t('vault.weak')
					: t('errors.generic');
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<AuthLayout
		:width="420"
		:title="t('vault.masterTitle')"
		:subtitle="t('vault.masterSubtitle')"
	>
		<form class="flex flex-col gap-4" @submit.prevent="submit">
			<AuthSteps :current="1" />
			<Field
				:label="t('vault.masterPassword')"
				:helper-text="t('vault.masterHint')"
			>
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
			<Alert status="info" :title="t('vault.masterDistinctTitle')">{{
				t('vault.masterDistinct')
			}}</Alert>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Button type="submit" size="lg" block :loading="busy">{{
				t('vault.masterSubmit')
			}}</Button>
		</form>
	</AuthLayout>
</template>
