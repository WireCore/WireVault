<script setup lang="ts">
	import { onMounted, ref } from 'vue';
	import { useI18n } from 'vue-i18n';
	import {
		Alert,
		Button,
		FormatDateTime,
		confirm,
	} from '@wirecore/wirelayer-vue';
	import ReauthPrompt from '../auth/ReauthPrompt.vue';
	import OpenInWebApp from '../OpenInWebApp.vue';
	import { useAppHost } from '../../host';
	import { errorCode } from '@wirevault/client/lib/errors';
	import type { MemberDto } from '@wirevault/client/lib/orgApi';
	import {
		deleteRequest,
		listRequests,
		type RecoveryRequestDto,
	} from '@wirevault/client/lib/recoveryApi';
	import { useRecoveryStore } from '@wirevault/client/stores/recovery';
	import { useVaultStore } from '@wirevault/client/stores/vault';
	import { useOrgErrorText } from './errorText';
	import Fingerprint from './Fingerprint.vue';

	// Shown only to owners and admins who opened the org key.
	const props = defineProps<{
		orgId: string;
		members: MemberDto[];
		userId: string;
	}>();
	const { t } = useI18n();
	const errorText = useOrgErrorText();
	const vault = useVaultStore();
	const recovery = useRecoveryStore();
	// Approving needs a fresh cookie session.
	const desktop = useAppHost().kind === 'desktop';

	const list = ref<RecoveryRequestDto[]>([]);
	const error = ref('');
	const busy = ref(false);
	// Set when the server wants a fresh session (403 A-RA): the approval runs
	// again after the login password.
	const pending = ref<(() => Promise<void>) | null>(null);

	async function load() {
		try {
			list.value = await vault.withProof(() => listRequests(props.orgId));
		} catch (e) {
			error.value = errorText(e);
		}
	}
	onMounted(load);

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
		await load();
	}

	async function approve(r: RecoveryRequestDto) {
		const sure = await confirm({
			title: t('recovery.approveTitle'),
			description: t('recovery.approveBody', { name: r.name }),
			confirmLabel: t('recovery.approve'),
			cancelLabel: t('recovery.cancel'),
			status: 'danger',
		});
		if (!sure) return;
		// The membership key as the members list shows it, never the request's.
		const listed = props.members.find((m) => m.memberId === r.memberId);
		await act(() => recovery.approve(props.orgId, r, listed));
	}

	const reject = (r: RecoveryRequestDto) =>
		act(() => vault.withProof(() => deleteRequest(r.id)));
</script>

<template>
	<section class="flex flex-col gap-2" data-testid="recovery-requests">
		<h3 class="font-semibold">{{ t('recovery.requestsTitle') }}</h3>
		<Alert v-if="error" status="danger">{{ error }}</Alert>
		<ReauthPrompt
			v-if="pending"
			@done="act(pending!, true)"
			@cancel="pending = null"
		/>
		<p v-if="!list.length">{{ t('recovery.noRequests') }}</p>
		<table v-else class="w-full text-left">
			<thead>
				<tr>
					<th>{{ t('orgs.name') }}</th>
					<th>{{ t('orgs.email') }}</th>
					<th>{{ t('recovery.requestedAt') }}</th>
					<th>{{ t('orgs.fingerprint') }}</th>
					<th />
				</tr>
			</thead>
			<tbody>
				<tr
					v-for="r in list"
					:key="r.id"
					data-testid="recovery-request"
				>
					<td>{{ r.name }}</td>
					<td>{{ r.email }}</td>
					<td><FormatDateTime :value="r.createdAt" /></td>
					<td><Fingerprint :public-key="r.userKey.publicKey" /></td>
					<td v-if="r.userId !== userId" class="flex gap-2">
						<OpenInWebApp
							v-if="desktop"
							:path="`/orgs/${orgId}`"
							:label="t('host.approve')"
						/>
						<Button v-else :loading="busy" @click="approve(r)">{{
							t('recovery.approve')
						}}</Button>
						<Button
							variant="secondary"
							:loading="busy"
							@click="reject(r)"
							>{{ t('recovery.reject') }}</Button
						>
					</td>
					<td v-else>{{ t('recovery.ownRequest') }}</td>
				</tr>
			</tbody>
		</table>
	</section>
</template>
