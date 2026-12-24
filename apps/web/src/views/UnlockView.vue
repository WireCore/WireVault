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
	import AccountRow from '../components/AccountRow.vue';
	import OpenInWebApp from '../components/OpenInWebApp.vue';
	import { useAppHost } from '../host';
	import { returnTo } from '../lib/returnTo';
	import { useVaultStore } from '@wirevault/client/stores/vault';

	const { t } = useI18n();
	const route = useRoute();
	const router = useRouter();
	const vault = useVaultStore();
	const host = useAppHost();
	const desktop = host.kind === 'desktop';

	const password = ref('');
	const error = ref('');
	// The wheel of the brand panel shakes after a wrong master password.
	const wrong = ref(false);
	// KEY_MISMATCH and KDF_PARAMS: the server's answer is not trustworthy, so
	// no retry hint.
	const serverWarning = ref(false);
	const busy = ref(false);

	async function submit() {
		error.value = '';
		wrong.value = false;
		serverWarning.value = false;
		busy.value = true;
		try {
			await vault.unlock(password.value);
			await router.push(returnTo(route.query) ?? { name: 'home' });
		} catch (e) {
			const code = (e as Error).message;
			if (code === 'KEY_MISMATCH' || code === 'KDF_PARAMS')
				serverWarning.value = true;
			else {
				wrong.value = code === 'DECRYPT_FAILED';
				error.value = wrong.value
					? t('vault.wrongPassword')
					: t('errors.generic');
			}
		} finally {
			busy.value = false;
		}
	}
</script>

<template>
	<AuthLayout
		:title="t('vault.unlockTitle')"
		:scene="wrong ? 'wrong' : 'unlock'"
	>
		<AccountRow />
		<form class="flex flex-col gap-4" @submit.prevent="submit">
			<Field
				:label="t('vault.masterPassword')"
				:error="wrong ? error : undefined"
			>
				<PasswordInput
					v-model="password"
					autocomplete="current-password"
					required
				/>
			</Field>
			<Alert v-if="vault.keysExisted" status="info">{{
				t('vault.keysExisted')
			}}</Alert>
			<Alert
				v-if="vault.keyChanged"
				status="warn"
				data-testid="key-changed"
				>{{ t('vault.keyChanged') }}</Alert
			>
			<Alert
				v-if="vault.rotateUnknown"
				status="warn"
				data-testid="rotate-unknown"
				>{{ t('errors.ROTATE_UNKNOWN') }}</Alert
			>
			<Alert v-if="route.query.recovered" status="success">{{
				t('recovery.activated')
			}}</Alert>
			<Alert v-if="serverWarning" status="danger">{{
				t('vault.serverMismatch')
			}}</Alert>
			<Alert v-if="error && !wrong" status="danger">{{ error }}</Alert>
			<Button type="submit" size="lg" block :loading="busy">{{
				t('vault.unlockSubmit')
			}}</Button>
			<Alert
				v-if="wrong"
				status="info"
				:title="t('vault.wrongPasswordTitle')"
				>{{ t('vault.wrongPasswordHint') }}</Alert
			>
		</form>
		<component :is="host.unlockExtra" v-if="host.unlockExtra" />
		<template #footer>
			<OpenInWebApp
				v-if="desktop"
				path="/recover"
				:label="t('vault.forgot')"
			/>
			<RouterLink v-else :to="{ name: 'recover' }">{{
				t('vault.forgot')
			}}</RouterLink>
		</template>
		<template #bottom>
			<Button variant="text" size="sm" @click="host.signOut()">{{
				t(host.signOutLabel ?? 'home.signOut')
			}}</Button>
		</template>
	</AuthLayout>
</template>
