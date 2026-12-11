<script setup lang="ts">
	import { computed, onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { Alert, Button, CopyButton } from '@wirecore/wirelayer-vue';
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
	// Shown once, right after creating.
	const token = ref('');
	const error = ref('');
	const busy = ref(false);
	// Set on 403 A-RA: the call runs again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);

	const command = computed(
		() =>
			`wirevault provision init --server ${window.location.origin} --token ${token.value}`
	);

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
				// PV-EX: someone else created it meanwhile; show it and refresh.
				if (errorCode(e) === 'PV-EX') {
					await load();
					emit('changed');
				}
				throw e;
			}
			await load();
			emit('changed');
		});

	onMounted(() => act(load));
</script>

<template>
	<div class="flex flex-col gap-2" data-testid="provisioner">
		<h3 class="font-semibold">{{ t('orgs.provisioner.title') }}</h3>
		<Alert v-if="error" status="danger" data-testid="provisioner-error">{{
			error
		}}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>

		<template v-if="token">
			<p>{{ t('orgs.provisioner.tokenHint') }}</p>
			<code data-testid="provisioner-command">{{ command }}</code>
			<CopyButton
				:value="command"
				:label="t('orgs.provisioner.copyCommand')"
			/>
		</template>

		<template v-if="provisioner">
			<p data-testid="provisioner-status">
				{{ t('orgs.provisioner.status') }}:
				{{
					provisioner.setUp
						? t('orgs.provisioner.setUp')
						: t('orgs.provisioner.waiting')
				}}
			</p>
			<p>
				{{ t('orgs.provisioner.fingerprint') }}:
				<Fingerprint :public-key="provisioner.membershipPublicKey" />
			</p>
			<p data-testid="provisioner-seen">
				{{ t('orgs.provisioner.lastSeen') }}:
				{{
					provisioner.lastSeenAt
						? new Date(provisioner.lastSeenAt).toLocaleString()
						: t('orgs.provisioner.never')
				}}
			</p>
		</template>
		<template v-else>
			<p>{{ t('orgs.provisioner.hint') }}</p>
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
