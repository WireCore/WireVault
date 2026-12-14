<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Badge,
		Button,
		CopyButton,
		DatePicker,
		Dialog,
		DialogContent,
		Input,
		Tooltip,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		deleteServiceAccount,
		listServiceAccounts,
		revokeServiceToken,
		type ServiceAccountDto,
		type ServiceTokenDto,
	} from '@wirevault/client/lib/serviceAccountApi';
	import { useOrgsStore } from '@wirevault/client/stores/orgs';
	import {
		createServiceAccount,
		createServiceToken,
	} from '@wirevault/client/stores/serviceAccounts';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useOrgErrorText } from './errorText';

	const props = defineProps<{ orgId: string }>();
	const { t } = useI18n();
	const errorText = useOrgErrorText();
	const vault = useVaultStore();
	const orgs = useOrgsStore();

	// A local date `YYYY-MM-DD` (what the picker uses) `days` from today.
	function day(days: number) {
		const d = new Date();
		d.setDate(d.getDate() + days);
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	}
	// Expiry is required: from tomorrow to a year ahead, 90 days by default.
	const minDay = day(1);
	const maxDay = day(365);

	const accounts = ref<ServiceAccountDto[]>([]);
	const error = ref('');
	const busy = ref(false);
	// Set on 403 A-RA: the call runs again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);
	// The dialog asks for the expiry (and a new account's name); `account`
	// null creates the account first.
	const form = ref<{ account: ServiceAccountDto | null } | null>(null);
	const name = ref('');
	const expiry = ref(day(90));
	// Shown once, in memory only, until the dialog closes.
	const token = ref('');
	const copied = ref(false);
	const open = computed(() => !!form.value || !!token.value);
	// Only a holder of the org key creates accounts and tokens.
	const holdsOrgKey = () => !!orgs.openedOrgKey(props.orgId);

	async function load() {
		accounts.value = await vault.withProof(() =>
			listServiceAccounts(props.orgId)
		);
	}

	async function act(action: () => Promise<void>, retry = false) {
		error.value = '';
		busy.value = true;
		try {
			await action();
			pending.value = null;
		} catch (e) {
			if (errorCode(e) === 'A-RA' && !retry) pending.value = action;
			else {
				pending.value = null;
				error.value = errorText(e);
			}
		} finally {
			busy.value = false;
		}
	}
	onMounted(() => act(load));

	function start(account: ServiceAccountDto | null) {
		error.value = '';
		name.value = '';
		expiry.value = day(90);
		form.value = { account };
	}

	const submit = () => {
		if (!(expiry.value >= minDay && expiry.value <= maxDay)) {
			error.value = t('orgs.serviceAccounts.expiryInvalid');
			return;
		}
		const expiresAt = new Date(`${expiry.value}T00:00:00`);
		return act(async () => {
			let account = form.value?.account;
			if (!account) {
				const created = await createServiceAccount(
					props.orgId,
					name.value.trim()
				);
				await load();
				account = accounts.value.find((a) => a.id === created.id);
				if (!account) throw new Error('SA-NF');
				// A repeat after A-RA only makes the token.
				form.value = { account };
			}
			token.value = await createServiceToken(
				props.orgId,
				account,
				expiresAt
			);
			copied.value = false;
			form.value = null;
			await load();
		});
	};

	async function close() {
		if (
			token.value &&
			!copied.value &&
			!(await confirm({
				title: t('orgs.serviceAccounts.notCopiedTitle'),
				description: t('orgs.serviceAccounts.notCopiedBody'),
				confirmLabel: t('orgs.serviceAccounts.closeAnyway'),
				cancelLabel: t('orgs.serviceAccounts.back'),
				status: 'danger',
			}))
		)
			return;
		token.value = '';
		form.value = null;
		pending.value = null;
		error.value = '';
	}

	const sure = (title: string, body: string, label: string) =>
		confirm({
			title,
			description: body,
			confirmLabel: label,
			cancelLabel: t('orgs.serviceAccounts.back'),
			status: 'danger',
		});

	async function revoke(account: ServiceAccountDto, tok: ServiceTokenDto) {
		if (
			!(await sure(
				t('orgs.serviceAccounts.revokeTitle'),
				t('orgs.serviceAccounts.revokeBody'),
				t('orgs.serviceAccounts.revoke')
			))
		)
			return;
		await act(async () => {
			await vault.withProof(() =>
				revokeServiceToken(props.orgId, account.id, tok.id)
			);
			await load();
		});
	}

	async function remove(account: ServiceAccountDto) {
		if (
			!(await sure(
				t('orgs.serviceAccounts.deleteTitle', { name: account.name }),
				t('orgs.serviceAccounts.deleteBody'),
				t('orgs.serviceAccounts.delete')
			))
		)
			return;
		await act(async () => {
			await vault.withProof(() =>
				deleteServiceAccount(props.orgId, account.id)
			);
			await load();
		});
	}

	const live = (tok: ServiceTokenDto) =>
		!tok.revokedAt && new Date(tok.expiresAt).getTime() > Date.now();
	const tokenState = (tok: ServiceTokenDto) =>
		tok.revokedAt
			? t('orgs.serviceAccounts.revoked')
			: live(tok)
				? t('orgs.serviceAccounts.expires', {
						date: new Date(tok.expiresAt).toLocaleDateString(),
					})
				: t('orgs.serviceAccounts.expired');
</script>

<template>
	<div class="flex flex-col gap-2" data-testid="service-accounts">
		<h3 class="font-semibold">{{ t('orgs.serviceAccounts.title') }}</h3>
		<p>{{ t('orgs.serviceAccounts.hint') }}</p>
		<Alert
			v-if="!holdsOrgKey()"
			status="info"
			data-testid="sa-no-org-key"
			>{{ t('orgs.serviceAccounts.noOrgKey') }}</Alert
		>
		<template v-if="!open">
			<Alert v-if="error" status="danger" data-testid="sa-error">{{
				error
			}}</Alert>
			<ReauthPrompt
				v-if="pending"
				@done="act(pending!, true)"
				@cancel="pending = null"
			/>
		</template>

		<ul class="flex flex-col gap-4">
			<li
				v-for="a in accounts"
				:key="a.id"
				:data-testid="`sa-${a.id}`"
				class="flex flex-col gap-2"
			>
				<div class="flex flex-wrap items-center gap-2">
					<span class="font-medium">{{ a.name }}</span>
					<Tooltip
						v-if="a.keyExposedAt"
						:content="t('orgs.serviceAccounts.exposedHint')"
					>
						<Badge data-testid="sa-exposed" tabindex="0">{{
							t('orgs.serviceAccounts.exposed')
						}}</Badge>
					</Tooltip>
					<Button
						size="sm"
						variant="secondary"
						:disabled="busy || !holdsOrgKey() || !a.orgWrap"
						data-testid="sa-new-token"
						@click="start(a)"
						>{{ t('orgs.serviceAccounts.newToken') }}</Button
					>
					<Button
						size="sm"
						variant="secondary"
						:disabled="busy"
						data-testid="sa-delete"
						@click="remove(a)"
						>{{ t('orgs.serviceAccounts.delete') }}</Button
					>
				</div>
				<p v-if="!a.orgWrap" class="text-sm">
					{{ t('orgs.serviceAccounts.noWrap') }}
				</p>
				<p v-if="!a.tokens.length" class="text-sm">
					{{ t('orgs.serviceAccounts.noTokens') }}
				</p>
				<ul class="flex flex-col gap-1 text-sm">
					<li
						v-for="tok in a.tokens"
						:key="tok.id"
						:data-testid="`sa-token-${tok.id}`"
						class="flex flex-wrap items-center gap-2"
					>
						<span>{{ tok.name || tok.id.slice(0, 8) }}</span>
						<span>{{ tokenState(tok) }}</span>
						<Button
							v-if="live(tok)"
							size="sm"
							variant="secondary"
							:disabled="busy"
							data-testid="sa-revoke"
							@click="revoke(a, tok)"
							>{{ t('orgs.serviceAccounts.revoke') }}</Button
						>
					</li>
				</ul>
			</li>
		</ul>
		<div>
			<Button
				variant="secondary"
				:disabled="busy || !holdsOrgKey()"
				data-testid="sa-create"
				@click="start(null)"
				>{{ t('orgs.serviceAccounts.create') }}</Button
			>
		</div>

		<Dialog :open="open" @update:open="$event || close()">
			<DialogContent :title="t('orgs.serviceAccounts.title')">
				<div v-if="token" class="flex flex-col gap-2">
					<p>{{ t('orgs.serviceAccounts.tokenOnce') }}</p>
					<code data-testid="sa-token" class="break-all">{{
						token
					}}</code>
					<CopyButton
						:value="token"
						:label="t('orgs.serviceAccounts.copy')"
						@click="copied = true"
					/>
				</div>
				<form
					v-else
					class="flex flex-col gap-2"
					@submit.prevent="submit"
				>
					<label v-if="!form?.account" class="flex flex-col gap-1">
						<span class="text-sm font-medium">{{
							t('orgs.serviceAccounts.name')
						}}</span>
						<Input
							v-model="name"
							required
							maxlength="64"
							data-testid="sa-name"
						/>
					</label>
					<label class="flex flex-col gap-1">
						<span class="text-sm font-medium">{{
							t('orgs.serviceAccounts.expiry')
						}}</span>
						<DatePicker
							:model-value="expiry"
							:min="minDay"
							:max="maxDay"
							:aria-label="t('orgs.serviceAccounts.expiry')"
							required
							data-testid="sa-expiry"
							@update:model-value="
								expiry = ($event as string | null) ?? ''
							"
						/>
					</label>
					<p class="text-sm">
						{{ t('orgs.serviceAccounts.expiryHint') }}
					</p>
					<Alert
						v-if="error"
						status="danger"
						data-testid="sa-error"
						>{{ error }}</Alert
					>
					<ReauthPrompt
						v-if="pending"
						@done="act(pending!, true)"
						@cancel="pending = null"
					/>
				</form>
				<template #footer>
					<Button v-if="token" data-testid="sa-done" @click="close">{{
						t('orgs.serviceAccounts.done')
					}}</Button>
					<Button
						v-else
						:loading="busy"
						:disabled="!form?.account && !name.trim()"
						data-testid="sa-submit"
						@click="submit"
						>{{
							form?.account
								? t('orgs.serviceAccounts.newToken')
								: t('orgs.serviceAccounts.create')
						}}</Button
					>
				</template>
			</DialogContent>
		</Dialog>
	</div>
</template>
