<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import {
		Alert,
		Button,
		Checkbox,
		Field,
		Input,
		PasswordInput,
	} from '@wirecore/wirelayer-vue';
	import AuthLayout from '../components/AuthLayout.vue';
	import ReauthPrompt from '../components/auth/ReauthPrompt.vue';
	import { useErrorText } from '@wirevault/ui/errorText';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		recoveryOrgs,
		type RecoveryOrgDto,
	} from '@wirevault/client/lib/recoveryApi';
	import { useRecoveryStore } from '@wirevault/client/stores/recovery';
	import { useVaultStore } from '@wirevault/client/stores/vault';

	const { t } = useI18n();
	const router = useRouter();
	const vault = useVaultStore();
	const recovery = useRecoveryStore();
	const errorText = useErrorText();

	// The orgs that can recover this account; without any, only the code.
	const orgs = ref<RecoveryOrgDto[]>([]);
	const chosen = ref(new Set<string>());
	const throughOrg = ref(false);
	onMounted(async () => {
		orgs.value = await recoveryOrgs().catch(() => []);
		chosen.value = new Set(orgs.value.map((o) => o.orgId));
	});
	function choose(orgId: string, on: boolean) {
		if (on) chosen.value.add(orgId);
		else chosen.value.delete(orgId);
	}

	const code = ref('');
	const password = ref('');
	const confirm = ref('');
	// Changing the wraps needs a fresh session (403 A-RA): sign in again, then
	// the recovery runs once more.
	const needLogin = ref(false);
	const error = ref('');
	const done = ref(false);
	const unmarked = ref(false);
	const serverWarning = ref(false);
	const busy = ref(false);

	async function reauthDone() {
		needLogin.value = false;
		await (throughOrg.value ? request() : submit());
	}

	async function request() {
		error.value = '';
		if (password.value !== confirm.value) {
			error.value = t('vault.mismatch');
			return;
		}
		busy.value = true;
		try {
			await recovery.requestThroughOrgs(password.value, [
				...chosen.value,
			]);
			// The codes first, then the wait view.
			await router.push({
				name: 'recovery-codes',
				query: { to: '/recovery-wait' },
			});
		} catch (e) {
			if (errorCode(e) === 'A-RA') needLogin.value = true;
			else
				error.value =
					(e as Error).message === 'WEAK_PASSWORD'
						? t('vault.weak')
						: errorText(e);
		} finally {
			busy.value = false;
		}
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
		:width="420"
		:title="t('vault.recoverTitle')"
		:subtitle="t('vault.recoverSubtitle')"
	>
		<div v-if="done" class="flex flex-col gap-4">
			<Alert status="success">{{ t('vault.recovered') }}</Alert>
			<Alert v-if="unmarked" status="warn">{{
				t('vault.recoveredUnmarked')
			}}</Alert>
			<Button size="lg" block @click="router.push({ name: 'home' })">{{
				t('vault.recoveredContinue')
			}}</Button>
		</div>
		<ReauthPrompt
			v-else-if="needLogin"
			@done="reauthDone"
			@cancel="needLogin = false"
		/>
		<form
			v-else-if="throughOrg"
			class="flex flex-col gap-4"
			@submit.prevent="request"
		>
			<div
				v-if="orgs.length"
				role="group"
				class="flex gap-0.5 rounded-full border border-line-2 p-[3px]"
			>
				<Button
					type="button"
					size="sm"
					class="flex-1"
					:variant="throughOrg ? 'text' : 'primary'"
					:aria-pressed="!throughOrg"
					@click="throughOrg = false"
					>{{ t('vault.recoveryCode') }}</Button
				>
				<Button
					type="button"
					size="sm"
					class="flex-1"
					:variant="throughOrg ? 'primary' : 'text'"
					:aria-pressed="throughOrg"
					@click="throughOrg = true"
					>{{ t('recovery.throughOrg') }}</Button
				>
			</div>
			<Alert status="info">{{ t('recovery.lockedHint') }}</Alert>
			<Field
				v-for="o in orgs"
				:key="o.orgId"
				:label="o.name"
				data-testid="recovery-choice"
			>
				<Checkbox
					:checked="chosen.has(o.orgId)"
					@update:checked="choose(o.orgId, $event === true)"
				/>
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
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<Button
				type="submit"
				size="lg"
				block
				:loading="busy"
				:disabled="!chosen.size"
				>{{ t('recovery.requestSubmit') }}</Button
			>
			<RouterLink
				v-if="orgs.some((o) => o.request)"
				:to="{ name: 'recovery-wait' }"
				>{{ t('recovery.showWaiting') }}</RouterLink
			>
		</form>
		<form v-else class="flex flex-col gap-4" @submit.prevent="submit">
			<div
				v-if="orgs.length"
				role="group"
				class="flex gap-0.5 rounded-full border border-line-2 p-[3px]"
			>
				<Button
					type="button"
					size="sm"
					class="flex-1"
					:variant="throughOrg ? 'text' : 'primary'"
					:aria-pressed="!throughOrg"
					@click="throughOrg = false"
					>{{ t('vault.recoveryCode') }}</Button
				>
				<Button
					type="button"
					size="sm"
					class="flex-1"
					:variant="throughOrg ? 'primary' : 'text'"
					:aria-pressed="throughOrg"
					@click="throughOrg = true"
					>{{ t('recovery.throughOrg') }}</Button
				>
			</div>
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
			<Alert v-if="serverWarning" status="danger">{{
				t('vault.serverMismatch')
			}}</Alert>
			<Alert v-if="error" status="danger">{{ error }}</Alert>
			<p class="m-0 text-[13px] text-muted">
				{{ t('vault.recoverNote') }}
			</p>
			<Button type="submit" size="lg" block :loading="busy">{{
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
