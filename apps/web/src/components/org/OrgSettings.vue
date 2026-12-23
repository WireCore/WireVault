<script setup lang="ts">
	import { ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import { useRouter } from 'vue-router';
	import { Alert, Button, Checkbox, confirm } from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import OpenInWebApp from '../OpenInWebApp.vue';
	import { useAppHost } from '../../host';
	import { authClient } from '../../lib/authClient';
	import { errorCode } from '@wirevault/client/lib/errors';
	import { orgCall } from '@wirevault/client/lib/orgAuth';
	import { setPolicy } from '@wirevault/client/lib/orgApi';
	import { useItemsStore } from '@wirevault/client/stores/items';
	import { useOrgsStore, type OrgInfo } from '@wirevault/client/stores/orgs';
	import { useSessionStore } from '@wirevault/client/stores/session';
	import { useOrgErrorText } from './errorText';
	import Fingerprint from './Fingerprint.vue';
	import ProvisionerSettings from './ProvisionerSettings.vue';
	import ServiceAccounts from './ServiceAccounts.vue';
	import SiemWebhooks from '../settings/SiemWebhooks.vue';
	import TemplateList from '../types/TemplateList.vue';

	const props = defineProps<{ org: OrgInfo }>();
	const emit = defineEmits<{ changed: [] }>();
	const { t } = useI18n();
	const router = useRouter();
	const errorText = useOrgErrorText();
	const items = useItemsStore();
	const orgs = useOrgsStore();
	const session = useSessionStore();
	// Policies and the provisioner need a fresh cookie session, leaving and
	// deleting go through `/api/auth`.
	const desktop = useAppHost().kind === 'desktop';

	const error = ref('');
	const busy = ref(false);
	// Set when the server wants a fresh session (403 A-RA): the action runs
	// again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);
	// Bumped to redraw the checkbox when the change was refused.
	const toggleKey = ref(0);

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

	const setFlag = (
		policy:
			| { adminsSeeAllVaults: boolean }
			| { recoveryEnabled: boolean }
			| { exportAllowed: boolean }
	) =>
		act(async () => {
			try {
				await setPolicy(props.org.id, policy);
				// The sync carries the policy.
				await items.load();
			} catch (e) {
				toggleKey.value++;
				throw e;
			}
		});

	const setSeeAll = (adminsSeeAllVaults: boolean) =>
		setFlag({ adminsSeeAllVaults });
	const setRecovery = (recoveryEnabled: boolean) =>
		setFlag({ recoveryEnabled });
	const setExport = (exportAllowed: boolean) => setFlag({ exportAllowed });

	async function sure(title: string, description: string, label: string) {
		return confirm({
			title,
			description,
			confirmLabel: label,
			cancelLabel: t('twoFactor.cancel'),
			status: 'danger',
		});
	}

	// Both end the membership: sync again (the org is gone from it), go back.
	async function leave() {
		if (
			!(await sure(
				t('orgs.leaveTitle'),
				t('orgs.leaveBody'),
				t('orgs.leave')
			))
		)
			return;
		await act(async () => {
			await orgCall(() =>
				authClient.organization.leave({ organizationId: props.org.id })
			);
			await items.load();
			await router.push({ name: 'orgs' });
		});
	}

	async function destroy() {
		if (
			!(await sure(
				t('orgs.deleteTitle'),
				t('orgs.deleteBody'),
				t('orgs.delete')
			))
		)
			return;
		await act(async () => {
			await orgCall(() =>
				authClient.organization.delete({ organizationId: props.org.id })
			);
			await items.load();
			await router.push({ name: 'orgs' });
		});
	}
</script>

<template>
	<section class="flex flex-col gap-6">
		<Alert v-if="error" status="danger" data-testid="settings-error">{{
			error
		}}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>

		<div
			v-if="desktop"
			class="flex flex-col items-start gap-2"
			data-testid="org-settings-web"
		>
			<p>{{ t('host.orgSettings') }}</p>
			<OpenInWebApp :path="`/orgs/${org.id}`" />
		</div>

		<div
			v-if="org.role !== 'member' && !desktop"
			class="flex flex-col gap-2"
		>
			<Checkbox
				:key="toggleKey"
				:checked="org.policy.adminsSeeAllVaults"
				:disabled="org.policy.recoveryEnabled"
				data-testid="policy-toggle"
				@update:checked="setSeeAll(!!$event)"
				>{{ t('orgs.adminsSeeAll') }}</Checkbox
			>
			<p>{{ t('orgs.adminsSeeAllHint') }}</p>
			<p v-if="org.policy.recoveryEnabled">
				{{ t('orgs.seeAllNeedsNoRecovery') }}
			</p>
		</div>

		<div
			v-if="org.role !== 'member' && !desktop"
			class="flex flex-col gap-2"
		>
			<Checkbox
				:key="toggleKey"
				:checked="org.policy.recoveryEnabled"
				:disabled="!org.policy.adminsSeeAllVaults"
				data-testid="recovery-toggle"
				@update:checked="setRecovery(!!$event)"
				>{{ t('orgs.recovery') }}</Checkbox
			>
			<p>{{ t('orgs.recoveryHint') }}</p>
			<p v-if="!org.policy.adminsSeeAllVaults">
				{{ t('orgs.recoveryNeedsSeeAll') }}
			</p>
		</div>

		<div
			v-if="org.role !== 'member' && !desktop"
			class="flex flex-col gap-2"
		>
			<Checkbox
				:key="toggleKey"
				:checked="org.policy.exportAllowed"
				data-testid="export-toggle"
				@update:checked="setExport(!!$event)"
				>{{ t('orgs.exportAllowed') }}</Checkbox
			>
			<p>{{ t('orgs.exportAllowedHint') }}</p>
		</div>

		<ProvisionerSettings
			v-if="org.role !== 'member' && !desktop"
			:org-id="org.id"
			@changed="emit('changed')"
		/>

		<ServiceAccounts
			v-if="org.role !== 'member' && !desktop"
			:org-id="org.id"
		/>

		<SiemWebhooks
			v-if="org.role !== 'member' && !desktop"
			:org-id="org.id"
		/>

		<div class="flex flex-col gap-2">
			<h3 class="font-semibold">{{ t('types.orgTitle') }}</h3>
			<p>{{ t('types.orgHint') }}</p>
			<TemplateList :scope="{ kind: 'org', orgId: org.id }" />
		</div>

		<div class="flex flex-col gap-2">
			<h3 class="font-semibold">{{ t('orgs.orgKeyFingerprint') }}</h3>
			<template v-if="org.orgKey">
				<Fingerprint :public-key="org.orgKey.publicKey" />
				<p>
					{{
						orgs.orgKeyHandle(org.id)
							? t('orgs.verified')
							: t('orgs.notVerified')
					}}
				</p>
				<Alert v-if="org.orgKey.stale" status="warn">{{
					t('orgs.rotationRecommended')
				}}</Alert>
			</template>
			<p v-else>{{ t('orgs.noOrgKey') }}</p>
		</div>

		<!-- `wirecloud` mode: memberships and orgs are WireCloud's. -->
		<div v-if="!session.wirecloud && !desktop" class="flex flex-wrap gap-2">
			<Button
				variant="secondary"
				:loading="busy"
				data-testid="org-leave"
				@click="leave"
				>{{ t('orgs.leave') }}</Button
			>
			<Button
				v-if="org.role === 'owner'"
				variant="secondary"
				:loading="busy"
				data-testid="org-delete"
				@click="destroy"
				>{{ t('orgs.delete') }}</Button
			>
		</div>
	</section>
</template>
