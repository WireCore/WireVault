<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Bot, Check, Copy } from '@lucide/vue';
	import {
		Alert,
		Badge,
		Button,
		DatePicker,
		Dialog,
		DialogContent,
		Input,
		Tooltip,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import ListRow from '../ListRow.vue';
	import { useCopy } from '../../send/useCopy';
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
	const { t, locale } = useI18n();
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
	const tokenExpiry = ref('');
	const tokenAccount = ref('');
	const {
		state: copyState,
		status: copyStatus,
		copy,
	} = useCopy(() => token.value, {
		copied: t('orgs.serviceAccounts.copied'),
		failed: t('orgs.serviceAccounts.copyFailed'),
	});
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
			tokenExpiry.value = expiresAt.toLocaleDateString(locale.value);
			tokenAccount.value = account.name;
			form.value = null;
			await load();
		});
	};

	// Only a successful write counts as copied (a denied clipboard does not).
	async function copyToken() {
		await copy();
		if (copyState.value === 'copied') copied.value = true;
	}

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

	// Active while a token is live; all revoked, or else expired.
	const accountState = (a: ServiceAccountDto) =>
		a.tokens.some(live)
			? 'active'
			: a.tokens.every((tok) => tok.revokedAt)
				? 'revoked'
				: 'expired';

	const live = (tok: ServiceTokenDto) =>
		!tok.revokedAt && new Date(tok.expiresAt).getTime() > Date.now();
	const tokenState = (tok: ServiceTokenDto) =>
		tok.revokedAt
			? t('orgs.serviceAccounts.revoked')
			: live(tok)
				? t('orgs.serviceAccounts.expires', {
						date: new Date(tok.expiresAt).toLocaleDateString(
							locale.value
						),
					})
				: t('orgs.serviceAccounts.expired');
</script>

<template>
	<div class="flex flex-col gap-3" data-testid="service-accounts">
		<div class="flex min-w-0 flex-col gap-0.5">
			<h2 class="m-0 text-lg font-semibold tracking-tight">
				{{ t('orgs.serviceAccounts.title') }}
			</h2>
			<p class="m-0 text-muted">
				{{ t('orgs.serviceAccounts.hint') }}
			</p>
		</div>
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

		<ul class="m-0 flex list-none flex-col gap-2 p-0">
			<ListRow
				v-for="a in accounts"
				:key="a.id"
				:data-testid="`sa-${a.id}`"
				:icon="Bot"
				:title="a.name"
			>
				<Tooltip
					v-if="a.keyExposedAt"
					:content="t('orgs.serviceAccounts.exposedHint')"
				>
					<Badge
						variant="warn"
						data-testid="sa-exposed"
						tabindex="0"
						>{{ t('orgs.serviceAccounts.exposed') }}</Badge
					>
				</Tooltip>
				<Badge
					v-else-if="a.tokens.length"
					:variant="accountState(a) === 'active' ? 'success' : 'warn'"
					>{{ t(`orgs.serviceAccounts.${accountState(a)}`) }}</Badge
				>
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
				<template #after>
					<p v-if="!a.orgWrap" class="m-0 text-sm text-muted">
						{{ t('orgs.serviceAccounts.noWrap') }}
					</p>
					<p v-if="!a.tokens.length" class="m-0 text-sm text-muted">
						{{ t('orgs.serviceAccounts.noTokens') }}
					</p>
					<ul class="m-0 flex list-none flex-col gap-1 p-0 text-sm">
						<li
							v-for="tok in a.tokens"
							:key="tok.id"
							:data-testid="`sa-token-${tok.id}`"
							class="flex flex-wrap items-center gap-2"
						>
							<span>{{ tok.name || tok.id.slice(0, 8) }}</span>
							<span class="text-muted">{{
								tokenState(tok)
							}}</span>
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
				</template>
			</ListRow>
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
			<DialogContent
				:title="
					token
						? t('orgs.serviceAccounts.tokenFor', {
								name: tokenAccount,
							})
						: t('orgs.serviceAccounts.title')
				"
			>
				<div v-if="token" class="flex flex-col gap-3">
					<p class="m-0 text-muted">
						{{ t('orgs.serviceAccounts.tokenOnce') }}
					</p>
					<div
						class="flex items-center gap-2 rounded-xl border border-line bg-bg-2 py-2 ps-3.5 pe-2"
					>
						<code
							data-testid="sa-token"
							class="min-w-0 flex-1 font-mono text-[13px] leading-normal [overflow-wrap:anywhere]"
							>{{ token }}</code
						>
					</div>
					<dl
						class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm"
					>
						<dt class="text-muted">
							{{ t('orgs.serviceAccounts.expiresLabel') }}
						</dt>
						<dd class="m-0">{{ tokenExpiry }}</dd>
					</dl>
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
					<p class="m-0 text-sm text-muted">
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
					<template v-if="token">
						<Button
							variant="outline"
							data-testid="sa-done"
							@click="close"
							>{{ t('orgs.serviceAccounts.done') }}</Button
						>
						<Button
							:leading-icon="
								copyState === 'copied' ? Check : Copy
							"
							@click="copyToken"
							>{{
								copyState === 'copied'
									? t('orgs.serviceAccounts.copied')
									: copyState === 'failed'
										? t('orgs.serviceAccounts.copyFailed')
										: t('orgs.serviceAccounts.copy')
							}}</Button
						>
						<span class="sr-only" role="status">{{
							copyStatus
						}}</span>
					</template>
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
