<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Check, Copy } from '@lucide/vue';
	import {
		Alert,
		Badge,
		Button,
		IconButton,
		Dialog,
		DialogContent,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import { useCopy } from '../../send/useCopy';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import { errorCode } from '@wirevault/client/lib/errors';
	import {
		createProvisioner,
		getProvisioner,
		type ProvisionerDto,
	} from '@wirevault/client/lib/orgApi';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useOrgErrorText } from './errorText';
	import Fingerprint from './Fingerprint.vue';

	const props = defineProps<{ orgId: string }>();
	const emit = defineEmits<{ changed: [] }>();
	const { t } = useI18n();
	const errorText = useOrgErrorText();
	const vault = useVaultStore();

	const provisioner = ref<ProvisionerDto | null>(null);
	// Shown once, right after creating, in a dialog that keeps it (in memory
	// only) until it is closed.
	const token = ref('');
	// The command was copied (button or selection): closing needs no question.
	const copied = ref(false);
	// Only a successful write counts (a denied clipboard does not).
	const {
		state: copyState,
		status: copyStatus,
		copy,
	} = useCopy(() => command.value, {
		copied: t('orgs.serviceAccounts.copied'),
		failed: t('orgs.serviceAccounts.copyFailed'),
	});
	async function copyCommand() {
		await copy();
		if (copyState.value === 'copied') copied.value = true;
	}
	const error = ref('');
	const busy = ref(false);
	// Set on 403 A-RA: the call runs again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);

	const command = computed(
		() =>
			`wirevault provision init --server ${window.location.origin} --token ${token.value}`
	);

	// The token is gone for good once the dialog closes: ask first, unless
	// the command was copied.
	async function closeSetup() {
		if (
			!copied.value &&
			!(await confirm({
				title: t('orgs.provisioner.closeTitle'),
				description: t('orgs.provisioner.closeText'),
				confirmLabel: t('orgs.provisioner.closeConfirm'),
				cancelLabel: t('orgs.provisioner.closeCancel'),
				status: 'warn',
			}))
		)
			return;
		token.value = '';
		copied.value = false;
	}

	async function load() {
		provisioner.value = await vault.withProof(() =>
			getProvisioner(props.orgId)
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

	const create = () =>
		act(async () => {
			try {
				const created = await vault.withProof(() =>
					createProvisioner(props.orgId)
				);
				token.value = created.setupToken;
			} catch (e) {
				// PV-EX: someone else created it meanwhile; the refreshed
				// status shows it, no message beside it.
				if (errorCode(e) !== 'PV-EX') throw e;
				await load();
				emit('changed');
				return;
			}
			await load();
			emit('changed');
		});

	onMounted(() => act(load));
</script>

<template>
	<div class="flex flex-col gap-3" data-testid="provisioner">
		<div class="flex flex-col gap-0.5">
			<h2 class="m-0 text-lg font-semibold tracking-tight">
				{{ t('orgs.provisioner.title') }}
			</h2>
			<p class="m-0 text-muted">{{ t('orgs.provisioner.intro') }}</p>
		</div>
		<Alert v-if="error" status="danger" data-testid="provisioner-error">{{
			error
		}}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>

		<Dialog :open="!!token" @update:open="$event || closeSetup()">
			<DialogContent :title="t('orgs.provisioner.setupTitle')">
				<div class="flex flex-col gap-3">
					<p class="m-0 text-muted">
						{{ t('orgs.provisioner.intro') }}
					</p>
					<p class="m-0 font-medium">
						{{ t('orgs.provisioner.stepCommand') }}
					</p>
					<div
						class="flex items-center gap-2 rounded-xl border border-line bg-bg-2 py-2 ps-3.5 pe-2"
					>
						<code
							data-testid="provisioner-command"
							class="min-w-0 flex-1 font-mono text-[13px] leading-normal [overflow-wrap:anywhere]"
							@copy="copied = true"
							>{{ command }}</code
						>
						<IconButton
							variant="text"
							:icon="copyState === 'copied' ? Check : Copy"
							:label="t('orgs.provisioner.copyCommand')"
							@click="copyCommand"
						/>
						<span class="sr-only" role="status">{{
							copyStatus
						}}</span>
					</div>
					<p class="m-0 text-sm text-muted">
						{{ t('orgs.provisioner.tokenHint') }}
					</p>
					<Alert status="warn">{{
						t('orgs.provisioner.hint')
					}}</Alert>
				</div>
				<template #footer>
					<Button @click="closeSetup">{{
						t('orgs.provisioner.done')
					}}</Button>
				</template>
			</DialogContent>
		</Dialog>

		<template v-if="provisioner">
			<p
				class="m-0 flex items-center gap-2"
				data-testid="provisioner-status"
			>
				<span class="text-muted"
					>{{ t('orgs.provisioner.status') }}:</span
				>
				<Badge :variant="provisioner.setUp ? 'success' : 'warn'">{{
					provisioner.setUp
						? t('orgs.provisioner.setUp')
						: provisioner.setupExpired
							? t('orgs.provisioner.expired')
							: t('orgs.provisioner.waiting')
				}}</Badge>
			</p>
			<Alert
				v-if="provisioner.setupExpired"
				status="warn"
				data-testid="provisioner-expired"
				>{{ t('orgs.provisioner.expiredHint') }}</Alert
			>
			<p class="m-0 flex flex-col gap-1">
				<span class="text-muted"
					>{{ t('orgs.provisioner.fingerprint') }}:</span
				>
				<Fingerprint :public-key="provisioner.membershipPublicKey" />
			</p>
			<p class="m-0" data-testid="provisioner-seen">
				<span class="text-muted"
					>{{ t('orgs.provisioner.lastSeen') }}:</span
				>
				{{
					provisioner.lastSeenAt
						? new Date(provisioner.lastSeenAt).toLocaleString()
						: t('orgs.provisioner.never')
				}}
			</p>
		</template>
		<template v-else>
			<Alert status="warn">{{ t('orgs.provisioner.hint') }}</Alert>
			<div>
				<Button
					variant="secondary"
					:loading="busy"
					data-testid="provisioner-create"
					@click="create"
					>{{ t('orgs.provisioner.create') }}</Button
				>
			</div>
		</template>
	</div>
</template>
